// 交易模式与交易逻辑的公共类型定义。
// "real" 表示真实交易，"sim" 表示模拟交易，后续两套逻辑文件都需实现 TradingLogic。

export type TradingMode = "real" | "sim";

export type TradeSide = "buy" | "sell";

export type TradeOrderType = "limit" | "market";

export interface TradeOrderRequest {
  code: string;
  side: TradeSide;
  type: TradeOrderType;
  price?: number;
  quantity: number;
}

export interface TradeOrder {
  orderId: string;
  code: string;
  side: TradeSide;
  type: TradeOrderType;
  price: number | null;
  quantity: number;
  filledQuantity: number;
  status: "pending" | "submitted" | "partially_filled" | "filled" | "cancelled" | "rejected";
  message?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TradePosition {
  code: string;
  name: string;
  quantity: number;
  availableQuantity: number;
  costPrice: number;
  marketPrice: number;
}

export interface TradeAccount {
  mode: TradingMode;
  availableCash: number;
  marketValue: number;
  totalAssets: number;
  positions: TradePosition[];
}

export interface TradingLogic {
  mode: TradingMode;
  label: string;
  getAccount(): Promise<TradeAccount>;
  placeOrder(request: TradeOrderRequest): Promise<TradeOrder>;
  cancelOrder(orderId: string): Promise<TradeOrder>;
  listOrders(): Promise<TradeOrder[]>;
}
