#!/usr/bin/env python3
"""AkShare fund data worker for TDQT.

Communicates with the Node server via newline-delimited JSON on stdin/stdout.
AkShare calls are serialized in this process because py_mini_racer is not
thread-safe; the Node side keeps a persistent worker and caches results.
"""

import json
import math
import sys
import time
import traceback
import warnings

warnings.filterwarnings("ignore")

_REAL_STDOUT = sys.stdout


def emit(payload):
    _REAL_STDOUT.write(json.dumps(payload, ensure_ascii=False, allow_nan=False) + "\n")
    _REAL_STDOUT.flush()


def safe_float(value):
    if value is None:
        return None
    try:
        if isinstance(value, str):
            text = value.strip().replace("%", "").replace(",", "")
            if text in ("", "-", "--", "---", "nan", "NaN", "None", "null"):
                return None
            value = float(text)
        else:
            value = float(value)
        if math.isnan(value) or math.isinf(value):
            return None
        return value
    except Exception:
        return None


def safe_text(value):
    if value is None:
        return ""
    try:
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return ""
    except Exception:
        pass
    text = str(value).strip()
    if text in ("nan", "NaN", "None", "NaT", "--", "---"):
        return ""
    return text


def safe_date(value):
    if value is None:
        return ""
    try:
        if hasattr(value, "strftime"):
            return value.strftime("%Y-%m-%d")
    except Exception:
        pass
    text = safe_text(value)
    if not text:
        return ""
    if " " in text:
        text = text.split(" ")[0]
    if "T" in text:
        text = text.split("T")[0]
    return text[:10]


def pick_column(columns, candidates):
    for candidate in candidates:
        if candidate in columns:
            return candidate
    for column in columns:
        for candidate in candidates:
            if candidate in str(column):
                return column
    return None


_import_time = time.time()


def load_akshare():
    import akshare as ak  # imported lazily to keep startup diagnostics clear
    return ak


ak = None


def get_ak():
    global ak
    if ak is None:
        ak = load_akshare()
    return ak


_directory_cache = {"at": 0.0, "items": []}
_ranking_cache = {"at": 0.0, "payload": None}
_open_nav_cache = {"at": 0.0, "map": None, "date": ""}
_money_map_cache = {"at": 0.0, "map": None}


def get_directory():
    now = time.time()
    if _directory_cache["items"] and now - _directory_cache["at"] < 12 * 3600:
        return _directory_cache["items"]

    aks = get_ak()
    df = aks.fund_name_em()
    if df is None or len(df) == 0:
        return []

    columns = list(df.columns)
    code_col = pick_column(columns, ["基金代码", "代码"])
    name_col = pick_column(columns, ["基金简称", "基金名称", "名称"])
    type_col = pick_column(columns, ["基金类型", "类型"])
    pinyin_col = pick_column(columns, ["拼音", "基金拼音"])
    items = []

    for row in df.to_dict("records"):
        code = safe_text(row.get(code_col))
        name = safe_text(row.get(name_col))
        if len(code) != 6 or not code.isdigit() or not name:
            continue
        items.append(
            {
                "code": code,
                "name": name,
                "type": safe_text(row.get(type_col)),
                "pinyin": safe_text(row.get(pinyin_col)).upper(),
            }
        )

    _directory_cache["items"] = items
    _directory_cache["at"] = now
    return items


def parse_money_rank(df):
    items = []
    if df is None or len(df) == 0:
        return items
    columns = list(df.columns)
    code_col = pick_column(columns, ["基金代码", "代码"])
    name_col = pick_column(columns, ["基金简称", "基金名称", "名称"])
    date_col = pick_column(columns, ["日期"])
    wan_col = pick_column(columns, ["万份收益"])
    seven_col = pick_column(columns, ["年化收益率7日", "7日年化"])
    r1m = pick_column(columns, ["近1月"])
    r3m = pick_column(columns, ["近3月"])
    r6m = pick_column(columns, ["近6月"])
    r1y = pick_column(columns, ["近1年"])
    r2y = pick_column(columns, ["近2年"])
    r3y = pick_column(columns, ["近3年"])
    r5y = pick_column(columns, ["近5年"])
    ytd = pick_column(columns, ["今年来"])
    since = pick_column(columns, ["成立来"])

    for row in df.to_dict("records"):
        code = safe_text(row.get(code_col))
        if len(code) != 6 or not code.isdigit():
            continue
        items.append(
            {
                "code": code,
                "name": safe_text(row.get(name_col)),
                "type": "货币型",
                "date": safe_date(row.get(date_col)),
                "nav": 1.0,
                "accumulatedNav": None,
                "dayPercent": None,
                "return1w": None,
                "return1m": safe_float(row.get(r1m)),
                "return3m": safe_float(row.get(r3m)),
                "return6m": safe_float(row.get(r6m)),
                "return1y": safe_float(row.get(r1y)),
                "return2y": safe_float(row.get(r2y)),
                "return3y": safe_float(row.get(r3y)),
                "returnYtd": safe_float(row.get(ytd)),
                "returnSince": safe_float(row.get(since)),
                "inceptionDate": "",
                "money": True,
                "exchangeTraded": False,
                "sevenDayYield": safe_float(row.get(seven_col)),
                "tenThousandYield": safe_float(row.get(wan_col)),
                "fiveYearReturn": safe_float(row.get(r5y)),
            }
        )
    return items


def get_money_map(force=False):
    now = time.time()
    if (
        not force
        and _money_map_cache["map"] is not None
        and now - _money_map_cache["at"] < 300
    ):
        return _money_map_cache["map"]

    aks = get_ak()
    df = aks.fund_money_rank_em()
    items = parse_money_rank(df)
    mapping = {item["code"]: item for item in items}
    _money_map_cache["map"] = mapping
    _money_map_cache["at"] = now
    return mapping


def get_ranking(force=False):
    now = time.time()
    if (
        not force
        and _ranking_cache["payload"] is not None
        and now - _ranking_cache["at"] < 300
    ):
        return _ranking_cache["payload"]

    aks = get_ak()
    items = []
    errors = []
    data_date = ""

    try:
        open_df = aks.fund_open_fund_rank_em(symbol="全部")
        columns = list(open_df.columns)
        code_col = pick_column(columns, ["基金代码", "代码"])
        name_col = pick_column(columns, ["基金简称", "基金名称", "名称"])
        date_col = pick_column(columns, ["日期"])
        nav_col = pick_column(columns, ["单位净值"])
        acc_col = pick_column(columns, ["累计净值"])
        day_col = pick_column(columns, ["日增长率"])
        r1w = pick_column(columns, ["近1周"])
        r1m = pick_column(columns, ["近1月"])
        r3m = pick_column(columns, ["近3月"])
        r6m = pick_column(columns, ["近6月"])
        r1y = pick_column(columns, ["近1年"])
        r2y = pick_column(columns, ["近2年"])
        r3y = pick_column(columns, ["近3年"])
        ytd = pick_column(columns, ["今年来"])
        since = pick_column(columns, ["成立来"])
        inception = pick_column(columns, ["成立日期"])

        for row in open_df.to_dict("records"):
            code = safe_text(row.get(code_col))
            if len(code) != 6 or not code.isdigit():
                continue
            date_text = safe_date(row.get(date_col))
            nav = safe_float(row.get(nav_col))
            if nav is None or nav <= 0:
                continue
            if date_text and date_text > data_date:
                data_date = date_text
            items.append(
                {
                    "code": code,
                    "name": safe_text(row.get(name_col)),
                    "type": "",
                    "date": date_text,
                    "nav": nav,
                    "accumulatedNav": safe_float(row.get(acc_col)),
                    "dayPercent": safe_float(row.get(day_col)),
                    "return1w": safe_float(row.get(r1w)),
                    "return1m": safe_float(row.get(r1m)),
                    "return3m": safe_float(row.get(r3m)),
                    "return6m": safe_float(row.get(r6m)),
                    "return1y": safe_float(row.get(r1y)),
                    "return2y": safe_float(row.get(r2y)),
                    "return3y": safe_float(row.get(r3y)),
                    "returnYtd": safe_float(row.get(ytd)),
                    "returnSince": safe_float(row.get(since)),
                    "inceptionDate": safe_date(row.get(inception)),
                    "money": False,
                    "exchangeTraded": False,
                    "sevenDayYield": None,
                    "tenThousandYield": None,
                }
            )
    except Exception as error:  # keep other fund classes available
        errors.append(f"open:{type(error).__name__}:{error}")

    try:
        money_items = parse_money_rank(aks.fund_money_rank_em())
        for item in money_items:
            if item["date"] and item["date"] > data_date:
                data_date = item["date"]
        items.extend(money_items)
        _money_map_cache["map"] = {item["code"]: item for item in money_items}
        _money_map_cache["at"] = now
    except Exception as error:
        errors.append(f"money:{type(error).__name__}:{error}")

    try:
        exchange_df = aks.fund_exchange_rank_em()
        columns = list(exchange_df.columns)
        code_col = pick_column(columns, ["基金代码", "代码"])
        name_col = pick_column(columns, ["基金简称", "基金名称", "名称"])
        type_col = pick_column(columns, ["类型"])
        date_col = pick_column(columns, ["日期"])
        nav_col = pick_column(columns, ["单位净值"])
        acc_col = pick_column(columns, ["累计净值"])
        r1w = pick_column(columns, ["近1周"])
        r1m = pick_column(columns, ["近1月"])
        r3m = pick_column(columns, ["近3月"])
        r6m = pick_column(columns, ["近6月"])
        r1y = pick_column(columns, ["近1年"])
        r2y = pick_column(columns, ["近2年"])
        r3y = pick_column(columns, ["近3年"])
        ytd = pick_column(columns, ["今年来"])
        since = pick_column(columns, ["成立来"])
        inception = pick_column(columns, ["成立日期"])

        for row in exchange_df.to_dict("records"):
            code = safe_text(row.get(code_col))
            if len(code) != 6 or not code.isdigit():
                continue
            date_text = safe_date(row.get(date_col))
            nav = safe_float(row.get(nav_col))
            if nav is None or nav <= 0:
                continue
            if date_text and date_text > data_date:
                data_date = date_text
            items.append(
                {
                    "code": code,
                    "name": safe_text(row.get(name_col)),
                    "type": safe_text(row.get(type_col)),
                    "date": date_text,
                    "nav": nav,
                    "accumulatedNav": safe_float(row.get(acc_col)),
                    "dayPercent": None,
                    "return1w": safe_float(row.get(r1w)),
                    "return1m": safe_float(row.get(r1m)),
                    "return3m": safe_float(row.get(r3m)),
                    "return6m": safe_float(row.get(r6m)),
                    "return1y": safe_float(row.get(r1y)),
                    "return2y": safe_float(row.get(r2y)),
                    "return3y": safe_float(row.get(r3y)),
                    "returnYtd": safe_float(row.get(ytd)),
                    "returnSince": safe_float(row.get(since)),
                    "inceptionDate": safe_date(row.get(inception)),
                    "money": False,
                    "exchangeTraded": True,
                    "sevenDayYield": None,
                    "tenThousandYield": None,
                }
            )
    except Exception as error:
        errors.append(f"exchange:{type(error).__name__}:{error}")

    payload = {"dataDate": data_date, "items": items, "errors": errors}
    if items:
        _ranking_cache["payload"] = payload
        _ranking_cache["at"] = now
    return payload


def get_open_nav_map(force=False):
    now = time.time()
    if (
        not force
        and _open_nav_cache["map"] is not None
        and now - _open_nav_cache["at"] < 300
    ):
        return _open_nav_cache["map"], _open_nav_cache["date"]

    aks = get_ak()
    df = aks.fund_open_nav_em()
    if df is None or len(df) == 0:
        return {}, ""

    columns = list(df.columns)
    code_col = pick_column(columns, ["基金代码", "代码"])
    name_col = pick_column(columns, ["基金简称", "基金名称", "名称"])
    unit_cols = [column for column in columns if str(column).endswith("-单位净值")]
    acc_cols = [column for column in columns if str(column).endswith("-累计净值")]
    unit_cols_sorted = sorted(unit_cols, reverse=True)
    nav_col = unit_cols_sorted[0] if unit_cols_sorted else None
    prev_nav_col = unit_cols_sorted[1] if len(unit_cols_sorted) > 1 else None
    acc_col = sorted(acc_cols, reverse=True)[0] if acc_cols else None
    growth_col = pick_column(columns, ["日增长值"])
    percent_col = pick_column(columns, ["日增长率"])
    subscribe_col = pick_column(columns, ["申购状态"])
    redeem_col = pick_column(columns, ["赎回状态"])
    fee_col = pick_column(columns, ["手续费"])
    quote_date = nav_col.split("-单位净值")[0] if nav_col else ""
    mapping = {}

    for row in df.to_dict("records"):
        code = safe_text(row.get(code_col))
        if len(code) != 6 or not code.isdigit():
            continue
        nav = safe_float(row.get(nav_col)) if nav_col else None
        if nav is None or nav <= 0:
            continue
        prev_nav = safe_float(row.get(prev_nav_col)) if prev_nav_col else None
        growth_value = safe_float(row.get(growth_col))
        percent = safe_float(row.get(percent_col))
        if prev_nav is None and growth_value is not None:
            prev_nav = nav - growth_value
        if percent is None and prev_nav and prev_nav > 0:
            percent = (nav / prev_nav - 1) * 100
        mapping[code] = {
            "code": code,
            "name": safe_text(row.get(name_col)),
            "date": quote_date,
            "nav": nav,
            "accumulatedNav": safe_float(row.get(acc_col)) if acc_col else None,
            "prevNav": prev_nav,
            "dayPercent": percent,
            "money": False,
            "subscribeStatus": safe_text(row.get(subscribe_col)),
            "redeemStatus": safe_text(row.get(redeem_col)),
            "fee": safe_text(row.get(fee_col)),
        }

    _open_nav_cache["map"] = mapping
    _open_nav_cache["date"] = quote_date
    _open_nav_cache["at"] = now
    return mapping, quote_date


def get_single_quote(code, is_money):
    if is_money:
        money_map = get_money_map()
        item = money_map.get(code)
        if not item:
            return None
        return {
            "code": code,
            "name": item["name"],
            "date": item["date"],
            "nav": 1.0,
            "accumulatedNav": None,
            "prevNav": 1.0,
            "dayPercent": None,
            "money": True,
            "sevenDayYield": item["sevenDayYield"],
            "tenThousandYield": item["tenThousandYield"],
            "return1w": item["return1w"],
            "return1m": item["return1m"],
            "return3m": item["return3m"],
            "return6m": item["return6m"],
            "return1y": item["return1y"],
            "returnYtd": item["returnYtd"],
            "returnSince": item["returnSince"],
        }

    if _open_nav_cache["map"] is not None and code in _open_nav_cache["map"]:
        return _open_nav_cache["map"][code]

    aks = get_ak()
    df = aks.fund_open_fund_info_em(symbol=code, indicator="单位净值走势")
    if df is None or len(df) == 0:
        money_map = get_money_map()
        item = money_map.get(code)
        if item:
            return {
                "code": code,
                "name": item["name"],
                "date": item["date"],
                "nav": 1.0,
                "accumulatedNav": None,
                "prevNav": 1.0,
                "dayPercent": None,
                "money": True,
                "sevenDayYield": item["sevenDayYield"],
                "tenThousandYield": item["tenThousandYield"],
                "return1w": item["return1w"],
                "return1m": item["return1m"],
                "return3m": item["return3m"],
                "return6m": item["return6m"],
                "return1y": item["return1y"],
                "returnYtd": item["returnYtd"],
                "returnSince": item["returnSince"],
            }
        return None

    columns = list(df.columns)
    date_col = pick_column(columns, ["净值日期"])
    nav_col = pick_column(columns, ["单位净值"])
    change_col = pick_column(columns, ["日增长率"])
    records = df.to_dict("records")
    valid = []
    for row in records:
        nav = safe_float(row.get(nav_col))
        date_text = safe_date(row.get(date_col))
        if nav is not None and nav > 0 and date_text:
            valid.append((date_text, nav, safe_float(row.get(change_col))))

    if not valid:
        return None

    valid.sort(key=lambda entry: entry[0])
    latest_date, latest_nav, latest_change = valid[-1]
    prev_nav = valid[-2][1] if len(valid) > 1 else latest_nav
    if latest_change is None and prev_nav > 0:
        latest_change = (latest_nav / prev_nav - 1) * 100

    accumulated_nav = None
    try:
        acc_df = aks.fund_open_fund_info_em(symbol=code, indicator="累计净值走势")
        if acc_df is not None and len(acc_df) > 0:
            acc_cols = list(acc_df.columns)
            acc_date_col = pick_column(acc_cols, ["净值日期"])
            acc_value_col = pick_column(acc_cols, ["累计净值"])
            acc_map = {}
            for row in acc_df.to_dict("records"):
                key = safe_date(row.get(acc_date_col))
                value = safe_float(row.get(acc_value_col))
                if key and value is not None:
                    acc_map[key] = value
            accumulated_nav = acc_map.get(latest_date) or acc_map.get(max(acc_map))
    except Exception:
        accumulated_nav = None

    name = ""
    for item in _directory_cache["items"]:
        if item["code"] == code:
            name = item["name"]
            break

    return {
        "code": code,
        "name": name,
        "date": latest_date,
        "nav": latest_nav,
        "accumulatedNav": accumulated_nav,
        "prevNav": prev_nav,
        "dayPercent": latest_change,
        "money": False,
    }


def get_quotes(codes, money_codes=None):
    money_codes = set(money_codes or [])
    quotes = {}
    use_bulk = (
        _open_nav_cache["map"] is not None
        or _money_map_cache["map"] is not None
        or len(codes) > 3
    )

    if use_bulk:
        money_map = get_money_map()
        need_open = any(
            safe_text(code) not in money_map and safe_text(code) not in money_codes
            for code in codes
        )
        open_map, _ = get_open_nav_map() if need_open else ({}, "")

        for raw_code in codes:
            code = safe_text(raw_code)
            if len(code) != 6 or not code.isdigit():
                continue
            if code in money_codes or code in money_map:
                item = money_map.get(code)
                if item:
                    quotes[code] = {
                        "code": code,
                        "name": item["name"],
                        "date": item["date"],
                        "nav": 1.0,
                        "accumulatedNav": None,
                        "prevNav": 1.0,
                        "dayPercent": None,
                        "money": True,
                        "sevenDayYield": item["sevenDayYield"],
                        "tenThousandYield": item["tenThousandYield"],
                        "return1w": item["return1w"],
                        "return1m": item["return1m"],
                        "return3m": item["return3m"],
                        "return6m": item["return6m"],
                        "return1y": item["return1y"],
                        "returnYtd": item["returnYtd"],
                        "returnSince": item["returnSince"],
                    }
                continue
            if code in open_map:
                quotes[code] = open_map[code]
        return {"quotes": quotes}

    for raw_code in codes:
        code = safe_text(raw_code)
        if len(code) != 6 or not code.isdigit():
            continue
        try:
            item = get_single_quote(code, code in money_codes)
            if item:
                quotes[code] = item
        except Exception:
            continue
    return {"quotes": quotes}

def get_nav(params):
    code = safe_text(params.get("code"))
    if len(code) != 6 or not code.isdigit():
        raise ValueError("invalid fund code")
    if params.get("money"):
        return {"code": code, "kind": "money", "items": []}

    aks = get_ak()
    df = aks.fund_open_fund_info_em(symbol=code, indicator="单位净值走势")
    if df is None or len(df) == 0:
        return {"code": code, "kind": "empty", "items": []}

    acc_map = {}
    try:
        acc_df = aks.fund_open_fund_info_em(symbol=code, indicator="累计净值走势")
        if acc_df is not None and len(acc_df) > 0:
            acc_cols = list(acc_df.columns)
            acc_date_col = pick_column(acc_cols, ["净值日期"])
            acc_value_col = pick_column(acc_cols, ["累计净值"])
            for row in acc_df.to_dict("records"):
                key = safe_date(row.get(acc_date_col))
                value = safe_float(row.get(acc_value_col))
                if key and value is not None:
                    acc_map[key] = value
    except Exception:
        acc_map = {}

    columns = list(df.columns)
    date_col = pick_column(columns, ["净值日期"])
    nav_col = pick_column(columns, ["单位净值"])
    change_col = pick_column(columns, ["日增长率"])
    items = []

    for row in df.to_dict("records"):
        date_text = safe_date(row.get(date_col))
        nav = safe_float(row.get(nav_col))
        if not date_text or nav is None or nav <= 0:
            continue
        items.append(
            {
                "date": date_text,
                "nav": nav,
                "accumulatedNav": acc_map.get(date_text),
                "changePercent": safe_float(row.get(change_col)),
            }
        )

    items.sort(key=lambda item: item["date"])
    return {"code": code, "kind": "nav", "items": items}


def handle(action, params):
    if action == "ping":
        return {"pong": True, "akshare": str(getattr(get_ak(), "__version__", ""))}
    if action == "directory":
        return {"items": get_directory()}
    if action == "ranking":
        return get_ranking(force=bool(params.get("force")))
    if action == "quotes":
        return get_quotes(params.get("codes") or [], params.get("moneyCodes") or [])
    if action == "nav":
        return get_nav(params)
    raise ValueError(f"unknown action: {action}")


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            action = request.get("action")
            params = request.get("params") or {}
            # Protect the JSON protocol from accidental library stdout output.
            sys.stdout = sys.stderr
            try:
                result = handle(action, params)
            finally:
                sys.stdout = _REAL_STDOUT
            emit({"id": request_id, "ok": True, "result": result})
        except Exception as error:
            emit(
                {
                    "id": request_id,
                    "ok": False,
                    "error": f"{type(error).__name__}: {error}",
                    "trace": traceback.format_exc()[-2000:],
                }
            )


if __name__ == "__main__":
    main()
