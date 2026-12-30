// 交易图表买入/卖出位置标记的公共解析工具。

import type { TradeChartMarker } from "./types";

export type ResolvedMarker = {
  time: string;
  date: string;
  side: "buy" | "sell";
  price: number;
  text: string;
  timestamp?: number;
  placeTime?: string;
  confirmTime?: string;
};

export function formatTradeMarkerTime(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed.slice(5);
  }
  const date = new Date(trimmed);
  if (!Number.isFinite(date.getTime())) {
    return trimmed;
  }
  const beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const month = String(beijing.getUTCMonth() + 1).padStart(2, "0");
  const day = String(beijing.getUTCDate()).padStart(2, "0");
  const hour = String(beijing.getUTCHours()).padStart(2, "0");
  const minute = String(beijing.getUTCMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

export function formatTradeMarkerText(
  marker: Pick<
    TradeChartMarker,
    "side" | "price" | "placeTime" | "confirmTime"
  >,
  digits: number
): string {
  const parts = [
    `${marker.side === "buy" ? "买" : "卖"} ${marker.price.toFixed(digits)}`,
  ];
  const place = formatTradeMarkerTime(marker.placeTime);
  const confirm = formatTradeMarkerTime(marker.confirmTime);
  if (place) {
    parts.push(`买入 ${place}`);
  }
  if (confirm) {
    parts.push(`确认 ${confirm}`);
  }
  return parts.join(" ");
}

/**
 * 把交易标记映射到图表已有的时间点上。
 * 标记日期不在图表数据中时，回退到不晚于该日期的最近一个数据点，避免标记丢失。
 */
export function resolveMarkersToDates(
  markers: TradeChartMarker[],
  sortedDates: string[],
  digits: number
): ResolvedMarker[] {
  if (markers.length === 0 || sortedDates.length === 0) {
    return [];
  }

  const available = new Set(sortedDates);
  const seen = new Set<string>();
  const result: ResolvedMarker[] = [];

  for (const marker of markers) {
    if (!marker.date || !Number.isFinite(marker.price) || marker.price <= 0) {
      continue;
    }

    let targetDate = marker.date;

    if (!available.has(targetDate)) {
      let best = "";
      for (const date of sortedDates) {
        if (date <= marker.date) {
          best = date;
        } else {
          break;
        }
      }
      if (!best) {
        continue;
      }
      targetDate = best;
    }

    const key = `${targetDate}:${marker.side}:${marker.price}:${marker.placeTime ?? ""}:${marker.confirmTime ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    result.push({
      time: targetDate,
      date: targetDate,
      side: marker.side,
      price: marker.price,
      text: formatTradeMarkerText(marker, digits),
      timestamp: marker.timestamp,
      placeTime: marker.placeTime,
      confirmTime: marker.confirmTime,
    });
  }

  return result;
}

export function lightweightMarkerStyle(side: "buy" | "sell"): {
  position: "belowBar" | "aboveBar";
  shape: "arrowUp" | "arrowDown";
  color: string;
} {
  return side === "buy"
    ? { position: "belowBar", shape: "arrowUp", color: "#ef5350" }
    : { position: "aboveBar", shape: "arrowDown", color: "#26a69a" };
}
