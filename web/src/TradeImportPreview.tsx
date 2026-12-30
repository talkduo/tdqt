import { useRef, useState } from "react";

import type {
  RealFundConfirmOrder,
  RealFundImportPreviewOrder,
  RealStockConfirmOrder,
  RealStockImportPreviewOrder,
} from "./api";

type CommonProps = {
  warnings: string[];
  skipped: number;
  onCancel?: () => void;
};

type StockProps = CommonProps & {
  market: "stock";
  initialOrders: RealStockImportPreviewOrder[];
  onConfirm: (orders: RealStockConfirmOrder[]) => Promise<void>;
};

type FundProps = CommonProps & {
  market: "fund";
  initialOrders: RealFundImportPreviewOrder[];
  onConfirm: (orders: RealFundConfirmOrder[]) => Promise<void>;
};

type TradeImportPreviewProps = StockProps | FundProps;

type StockPreviewRow = {
  key: number;
  code: string;
  name: string;
  price: string;
  quantity: string;
  time: string;
  duplicate: boolean;
};

type FundPreviewRow = {
  key: number;
  code: string;
  name: string;
  amount: string;
  time: string;
  confirmDate: string;
  nav: string;
  ratePercent: string;
  fee: string;
  shares: string;
  duplicate: boolean;
};

type StockField = "code" | "name" | "price" | "quantity" | "time";
type FundField =
  | "code"
  | "name"
  | "amount"
  | "time"
  | "confirmDate"
  | "nav"
  | "ratePercent"
  | "fee"
  | "shares";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function toDateTimeLocal(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return "";
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate()
  )}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds()
  )}`;
}

function fromDateTimeLocal(value: string): string {
  if (!value.trim()) {
    return "";
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function trimNumber(value: number, digits: number): string {
  if (!Number.isFinite(value)) {
    return "";
  }
  const fixed = value.toFixed(digits);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

// 与后端 calcPurchase 保持一致，手动修正金额/净值/费率时即时重算申购费和份额
function calcFundPreview(
  amountRaw: string,
  navRaw: string,
  rateRaw: string
): { fee: number; shares: number } | null {
  const amount = Number(amountRaw);
  const nav = Number(navRaw);
  const ratePercent = Number(rateRaw);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !Number.isFinite(nav) ||
    nav <= 0 ||
    !Number.isFinite(ratePercent) ||
    ratePercent < 0
  ) {
    return null;
  }
  const amountCents = Math.round(amount * 100);
  const navScaled = Math.max(1, Math.round(nav * 10000));
  const rateBp = Math.round(Math.min(10, ratePercent) * 100);
  if (amountCents <= 0) {
    return null;
  }
  const denominator = BigInt(10000 + rateBp);
  const netAmountCents = Number(
    (BigInt(amountCents) * 10000n * 2n + denominator) / (denominator * 2n)
  );
  const feeCents = amountCents - netAmountCents;
  const navBig = BigInt(navScaled);
  const sharesScaled = Number(
    (BigInt(netAmountCents) * 1000000n * 2n + navBig) / (navBig * 2n)
  );
  return { fee: feeCents / 100, shares: sharesScaled / 10000 };
}

function buildStockOrders(rows: StockPreviewRow[]): RealStockConfirmOrder[] {
  return rows.map((row, index) => {
    const label = `第 ${index + 1} 行`;
    const code = row.code.trim();
    const price = Number(row.price);
    const quantity = Number(row.quantity);
    const time = fromDateTimeLocal(row.time);
    if (!code) {
      throw new Error(`${label}股票代码不能为空`);
    }
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error(`${label}价格无效`);
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`${label}数量无效`);
    }
    if (!time) {
      throw new Error(`${label}下单时间无效`);
    }
    return {
      code,
      name: row.name.trim(),
      price,
      quantity,
      time,
    };
  });
}

function buildFundOrders(rows: FundPreviewRow[]): RealFundConfirmOrder[] {
  return rows.map((row, index) => {
    const label = `第 ${index + 1} 行`;
    const code = row.code.trim();
    const amount = Number(row.amount);
    const nav = Number(row.nav);
    const rate = Number(row.ratePercent);
    const fee = Number(row.fee);
    const shares = Number(row.shares);
    const time = fromDateTimeLocal(row.time);
    const confirmDate = row.confirmDate.trim();
    if (!code) {
      throw new Error(`${label}基金代码不能为空`);
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`${label}金额无效`);
    }
    if (!Number.isFinite(nav) || nav <= 0) {
      throw new Error(`${label}净值无效`);
    }
    if (!Number.isFinite(rate) || rate < 0 || rate > 10) {
      throw new Error(`${label}申购费率需在 0–10 之间`);
    }
    if (!Number.isFinite(fee) || fee < 0 || fee >= amount) {
      throw new Error(`${label}申购费无效`);
    }
    if (!Number.isFinite(shares) || shares <= 0) {
      throw new Error(`${label}确认份额无效`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(confirmDate)) {
      throw new Error(`${label}确认日期无效`);
    }
    if (!time) {
      throw new Error(`${label}下单时间无效`);
    }
    return {
      code,
      name: row.name.trim(),
      amount,
      time,
      confirmDate,
      nav,
      ratePercent: rate,
      fee,
      shares,
    };
  });
}

export function TradeImportPreview(props: TradeImportPreviewProps) {
  const rowKeyRef = useRef(0);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockRows, setStockRows] = useState<StockPreviewRow[]>(() => {
    if (props.market !== "stock") {
      return [];
    }
    return props.initialOrders.map((order) => ({
      key: (rowKeyRef.current += 1),
      code: order.code,
      name: order.name,
      price: trimNumber(order.price, 4),
      quantity: String(order.quantity),
      time: toDateTimeLocal(order.time),
      duplicate: order.duplicate,
    }));
  });
  const [fundRows, setFundRows] = useState<FundPreviewRow[]>(() => {
    if (props.market !== "fund") {
      return [];
    }
    return props.initialOrders.map((order) => ({
      key: (rowKeyRef.current += 1),
      code: order.code,
      name: order.name,
      amount: order.amount.toFixed(2),
      time: toDateTimeLocal(order.time),
      confirmDate: order.confirmDate,
      nav: order.nav.toFixed(4),
      ratePercent: trimNumber(order.ratePercent, 4),
      fee: order.fee.toFixed(2),
      shares: order.shares.toFixed(2),
      duplicate: order.duplicate,
    }));
  });

  function updateStockRow(key: number, field: StockField, value: string) {
    setStockRows((rows) =>
      rows.map((row) => (row.key === key ? { ...row, [field]: value } : row))
    );
  }

  function updateFundRow(key: number, field: FundField, value: string) {
    setFundRows((rows) =>
      rows.map((row) => {
        if (row.key !== key) {
          return row;
        }
        const next = { ...row, [field]: value };
        if (
          field === "amount" ||
          field === "nav" ||
          field === "ratePercent"
        ) {
          const calc = calcFundPreview(
            next.amount,
            next.nav,
            next.ratePercent
          );
          if (calc) {
            next.fee = calc.fee.toFixed(2);
            next.shares = calc.shares.toFixed(2);
          }
        }
        return next;
      })
    );
  }

  function deleteRow(key: number) {
    if (props.market === "stock") {
      setStockRows((rows) => rows.filter((row) => row.key !== key));
    } else {
      setFundRows((rows) => rows.filter((row) => row.key !== key));
    }
  }

  async function handleConfirm() {
    if (confirming) {
      return;
    }
    setConfirming(true);
    setError(null);
    try {
      if (props.market === "stock") {
        if (stockRows.length === 0) {
          throw new Error("请至少保留一条有效记录再确认导入");
        }
        await props.onConfirm(buildStockOrders(stockRows));
      } else {
        if (fundRows.length === 0) {
          throw new Error("请至少保留一条有效记录再确认导入");
        }
        await props.onConfirm(buildFundOrders(fundRows));
      }
    } catch (confirmError) {
      setError(
        confirmError instanceof Error ? confirmError.message : "确认导入失败"
      );
    } finally {
      setConfirming(false);
    }
  }

  const totalRows =
    props.market === "stock" ? stockRows.length : fundRows.length;

  return (
    <div className="trade-import-preview">
      <div className="trade-import-preview-head">
        识别结果预览（可手动修正，确认后不可更改）
      </div>
      {(props.warnings.length > 0 || props.skipped > 0) && (
        <div className="trade-import-preview-warnings">
          {props.skipped > 0 && (
            <span>
              识别阶段已跳过 {props.skipped} 条记录
            </span>
          )}
          {props.warnings.map((warning, index) => (
            <span key={index}>{warning}</span>
          ))}
        </div>
      )}

      {props.market === "stock" ? (
        <div className="trade-import-table-wrap">
          <table className="trade-import-table">
            <thead>
              <tr>
                <th>代码</th>
                <th>名称</th>
                <th>成交价</th>
                <th>数量</th>
                <th>金额</th>
                <th>下单时间</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {stockRows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <input
                      className="w-code"
                      value={row.code}
                      onChange={(event) =>
                        updateStockRow(row.key, "code", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-name"
                      value={row.name}
                      onChange={(event) =>
                        updateStockRow(row.key, "name", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="0"
                      step="0.001"
                      value={row.price}
                      onChange={(event) =>
                        updateStockRow(row.key, "price", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="1"
                      step="1"
                      value={row.quantity}
                      onChange={(event) =>
                        updateStockRow(row.key, "quantity", event.target.value)
                      }
                    />
                  </td>
                  <td className="trade-import-computed">
                    {(
                      Number(row.price || 0) * Number(row.quantity || 0)
                    ).toFixed(2)}
                  </td>
                  <td>
                    <input
                      className="w-time"
                      type="datetime-local"
                      step="1"
                      value={row.time}
                      onChange={(event) =>
                        updateStockRow(row.key, "time", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    {row.duplicate && (
                      <span className="trade-import-dup">已存在</span>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      disabled={confirming}
                      onClick={() => deleteRow(row.key)}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="trade-import-table-wrap">
          <table className="trade-import-table fund">
            <thead>
              <tr>
                <th>基金代码</th>
                <th>基金名称</th>
                <th>申购金额</th>
                <th>下单时间</th>
                <th>确认日</th>
                <th>确认净值</th>
                <th>费率%</th>
                <th>申购费</th>
                <th>确认份额</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {fundRows.map((row) => (
                <tr key={row.key}>
                  <td>
                    <input
                      className="w-code"
                      value={row.code}
                      onChange={(event) =>
                        updateFundRow(row.key, "code", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-name"
                      value={row.name}
                      onChange={(event) =>
                        updateFundRow(row.key, "name", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.amount}
                      onChange={(event) =>
                        updateFundRow(row.key, "amount", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-time"
                      type="datetime-local"
                      step="1"
                      value={row.time}
                      onChange={(event) =>
                        updateFundRow(row.key, "time", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-date"
                      type="date"
                      value={row.confirmDate}
                      onChange={(event) =>
                        updateFundRow(row.key, "confirmDate", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="0"
                      step="0.0001"
                      value={row.nav}
                      onChange={(event) =>
                        updateFundRow(row.key, "nav", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-small"
                      type="number"
                      min="0"
                      max="10"
                      step="0.01"
                      value={row.ratePercent}
                      onChange={(event) =>
                        updateFundRow(
                          row.key,
                          "ratePercent",
                          event.target.value
                        )
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.fee}
                      onChange={(event) =>
                        updateFundRow(row.key, "fee", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="w-num"
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.shares}
                      onChange={(event) =>
                        updateFundRow(row.key, "shares", event.target.value)
                      }
                    />
                  </td>
                  <td>
                    {row.duplicate && (
                      <span className="trade-import-dup">已存在</span>
                    )}
                    <button
                      type="button"
                      className="btn small"
                      disabled={confirming}
                      onClick={() => deleteRow(row.key)}
                    >
                      删除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="trade-import-preview-footer">
        <span className="trade-import-preview-summary">
          共 {totalRows} 笔；重复记录会在确认时跳过
          {props.market === "fund"
            ? "；修改金额/净值/费率会自动重算申购费和份额，也可直接手改"
            : ""}
        </span>
        <button
          type="button"
          className="btn small primary"
          disabled={confirming || totalRows === 0}
          onClick={() => void handleConfirm()}
        >
          {confirming ? "确认导入中..." : "确认导入（锁定后不可更改）"}
        </button>
        {props.onCancel && (
          <button
            type="button"
            className="btn small"
            disabled={confirming}
            onClick={props.onCancel}
          >
            取消
          </button>
        )}
      </div>
      {error && (
        <div className="trade-import-message error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
