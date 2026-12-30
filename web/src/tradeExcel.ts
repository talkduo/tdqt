import * as XLSX from "xlsx";

import type { TradeMarket, TradeOrder, TradingMode } from "./trading/types";

export type ParsedExcelOrders = {
  stockRows: Array<Record<string, unknown>>;
  fundRows: Array<Record<string, unknown>>;
  warnings: string[];
  skipped: number;
};

const fieldAliases: Record<string, string[]> = {
  market: ["交易类型", "市场", "类型", "assetType", "market"],
  code: ["代码", "基金代码", "股票代码", "code"],
  name: ["名称", "基金名称", "股票名称", "name"],
  side: ["方向", "买卖方向", "side"],
  time: ["下单时间", "买入时间", "委托时间", "时间", "createdAt", "time"],
  confirmDate: ["确认日期", "确认日", "confirmDate"],
  price: ["价格/净值", "价格", "净值", "确认净值", "成交价", "price", "nav"],
  quantity: ["数量/份额", "数量", "份额", "确认份额", "quantity", "shares"],
  amount: ["金额", "申购金额", "买入金额", "成交金额", "amount"],
  fee: ["费用", "申购费", "手续费", "fee"],
  rate: ["费率", "费率%", "申购费率", "ratePercent", "rate"],
  status: ["状态", "status"],
  message: ["备注", "message"],
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[\s%（）()：:/]/g, "");
}

function pickField(
  row: Record<string, unknown>,
  aliases: string[]
): unknown {
  const normalized = new Map<string, unknown>();
  for (const [key, value] of Object.entries(row)) {
    normalized.set(normalizeHeader(key), value);
  }
  for (const alias of aliases) {
    const value = normalized.get(normalizeHeader(alias));
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      return value;
    }
  }
  return undefined;
}

function parseNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  const text = String(value).trim().replace(/,/g, "").replace(/%$/, "");
  if (!text) {
    return undefined;
  }
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatDateParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number
): string {
  return `${year}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}:${pad2(second)}`;
}

function parseExcelDateCell(value: unknown, withTime: boolean): string {
  if (value === undefined || value === null || value === "") {
    return "";
  }
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      return "";
    }
    const year = value.getFullYear();
    const month = value.getMonth() + 1;
    const day = value.getDate();
    if (!withTime) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return formatDateParts(
      year,
      month,
      day,
      value.getHours(),
      value.getMinutes(),
      value.getSeconds()
    );
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) {
      if (!withTime) {
        return `${parsed.y}-${pad2(parsed.m)}-${pad2(parsed.d)}`;
      }
      return formatDateParts(
        parsed.y,
        parsed.m,
        parsed.d,
        parsed.H,
        parsed.M,
        Math.floor(parsed.S)
      );
    }
  }
  let text = String(value)
    .trim()
    .replace(/年|月/g, "-")
    .replace(/日/g, " ")
    .replace(/\//g, "-")
    .replace(/：/g, ":")
    .replace(/\s+/g, " ");
  if (!withTime) {
    const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
      return `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
    }
    return text;
  }
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) {
    text = `${text} 15:00:00`;
  }
  return text;
}

function beijingDateTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return iso;
  }
  const bj = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return formatDateParts(
    bj.getUTCFullYear(),
    bj.getUTCMonth() + 1,
    bj.getUTCDate(),
    bj.getUTCHours(),
    bj.getUTCMinutes(),
    bj.getUTCSeconds()
  );
}

function fileStamp(date: Date): string {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(
    date.getDate()
  )}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(
    date.getSeconds()
  )}`;
}

export function exportOrdersToExcel(
  orders: TradeOrder[],
  market: TradeMarket,
  tradeMode: TradingMode
): void {
  if (orders.length === 0) {
    throw new Error("没有可导出的交易记录");
  }
  const isFund = market === "fund";
  const rows = orders.map((order) => {
    const isBuy = order.side === "buy";
    const amount = isFund
      ? isBuy && order.amount !== undefined
        ? Number((order.amount + (order.fee ?? 0)).toFixed(2))
        : order.amount
      : order.amount ??
        (order.price !== null && order.price !== undefined
          ? Number((order.price * order.quantity).toFixed(2))
          : undefined);
    const rate =
      isFund &&
      order.fee !== undefined &&
      order.amount !== undefined &&
      order.amount > 0
        ? Number(((order.fee / order.amount) * 100).toFixed(4))
        : "";
    return {
      交易类型: isFund ? "场外基金" : "股票",
      代码: order.code,
      名称: order.name ?? "",
      方向: isBuy ? "买入" : "卖出",
      下单时间: beijingDateTime(order.createdAt),
      确认日期: order.confirmDate ?? "",
      价格净值: order.price ?? "",
      数量份额: order.quantity || "",
      金额: amount ?? "",
      费用: order.fee ?? 0,
      费率: rate,
      状态: order.status,
      备注: order.message ?? "",
    };
  });

  const sheet = XLSX.utils.json_to_sheet(rows);
  sheet["!cols"] = [
    { wch: 10 },
    { wch: 12 },
    { wch: 22 },
    { wch: 8 },
    { wch: 20 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 28 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "交易记录");
  XLSX.writeFile(
    workbook,
    `tdqt-${isFund ? "fund" : "stock"}-${tradeMode}-${fileStamp(new Date())}.xlsx`
  );
}

function detectMarket(
  row: Record<string, unknown>,
  code: string
): TradeMarket {
  const marketText = String(
    pickField(row, fieldAliases.market) ?? ""
  ).toLowerCase();
  if (/基金|fund|场外/.test(marketText)) {
    return "fund";
  }
  if (/股票|stock/.test(marketText)) {
    return "stock";
  }
  const upper = code.toUpperCase();
  if (upper.startsWith("OF")) {
    return "fund";
  }
  if (/^(SH|SZ|HK)/.test(upper)) {
    return "stock";
  }
  const price = parseNumber(pickField(row, fieldAliases.price));
  const quantity = parseNumber(pickField(row, fieldAliases.quantity));
  const amount = parseNumber(pickField(row, fieldAliases.amount));
  if (price !== undefined && quantity !== undefined && amount === undefined) {
    return "stock";
  }
  return "fund";
}

export async function parseOrdersExcelFile(
  file: File
): Promise<ParsedExcelOrders> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array", cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error("Excel 文件中没有工作表");
  }
  const sheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
  });
  if (rawRows.length === 0) {
    throw new Error("Excel 文件中没有数据行");
  }

  const stockRows: Array<Record<string, unknown>> = [];
  const fundRows: Array<Record<string, unknown>> = [];
  const warnings: string[] = [];
  let skipped = 0;

  for (const row of rawRows) {
    const rawCode = pickField(row, fieldAliases.code);
    const code = String(rawCode ?? "").trim().toUpperCase();
    if (!code) {
      skipped += 1;
      continue;
    }
    const sideText = String(pickField(row, fieldAliases.side) ?? "").trim();
    if (sideText && /卖|sell/i.test(sideText)) {
      skipped += 1;
      warnings.push(`已跳过卖出记录：${code}`);
      continue;
    }

    const market = detectMarket(row, code);
    const name = String(pickField(row, fieldAliases.name) ?? "").trim();
    const time = parseExcelDateCell(
      pickField(row, fieldAliases.time),
      true
    );
    const price = parseNumber(pickField(row, fieldAliases.price));
    const quantity = parseNumber(pickField(row, fieldAliases.quantity));
    const amount = parseNumber(pickField(row, fieldAliases.amount));
    const fee = parseNumber(pickField(row, fieldAliases.fee));
    const rate = parseNumber(pickField(row, fieldAliases.rate));
    const confirmDate = parseExcelDateCell(
      pickField(row, fieldAliases.confirmDate),
      false
    );

    if (market === "stock") {
      const finalPrice =
        price ?? (amount !== undefined && quantity ? amount / quantity : undefined);
      const finalQuantity =
        quantity ?? (price !== undefined && amount ? amount / price : undefined);
      if (
        finalPrice === undefined ||
        finalPrice <= 0 ||
        finalQuantity === undefined ||
        finalQuantity <= 0
      ) {
        skipped += 1;
        warnings.push(`跳过无效股票记录：${code}`);
        continue;
      }
      stockRows.push({
        code,
        name,
        price: finalPrice,
        quantity: finalQuantity,
        time,
      });
      continue;
    }

    const netAmount =
      price !== undefined && quantity !== undefined
        ? price * quantity
        : undefined;
    const finalAmount =
      amount ?? (netAmount !== undefined ? netAmount + (fee ?? 0) : undefined);
    if (finalAmount === undefined || finalAmount <= 0) {
      skipped += 1;
      warnings.push(`跳过无效基金记录：${code}`);
      continue;
    }
    const fundRow: Record<string, unknown> = {
      code,
      name,
      amount: finalAmount,
      time,
      status: "买入",
    };
    if (confirmDate) {
      fundRow.confirmDate = confirmDate;
    }
    if (price !== undefined) {
      fundRow.nav = price;
    }
    if (quantity !== undefined) {
      fundRow.shares = quantity;
    }
    if (fee !== undefined) {
      fundRow.fee = fee;
    }
    if (rate !== undefined) {
      fundRow.ratePercent = rate;
    }
    fundRows.push(fundRow);
  }

  if (stockRows.length === 0 && fundRows.length === 0) {
    throw new Error(warnings[0] || "Excel 中没有可导入的买入记录");
  }

  return { stockRows, fundRows, warnings, skipped };
}
