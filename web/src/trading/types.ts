// 交易模式与交易逻辑的公共类型定义。
// "real" 表示真实交易，"sim" 表示模拟交易，后续两套逻辑文件都需实现 TradingLogic。

export type TradingMode = "real" | "sim";

// 模拟交易市场：stock 使用 aaeddy/stock 规则，fund 使用 liujiayii/fund-plan 规则
export type TradeMarket = "stock" | "fund";

export type TradeSide = "buy" | "sell";

export type TradeOrderType = "limit" | "market";

export interface TradeOrderRequest {
  mode?: TradingMode;
  market: TradeMarket;
  code: string;
  name?: string;
  side: TradeSide;
  type?: TradeOrderType;
  price?: number;
  quantity?: number;
  amount?: number;
}

// 图表买卖点标记：按当前交易模式读取对应数据（模拟盘标记或真实截图导入的买入订单）
export interface TradeChartMarker {
  code: string;
  date: string; // 北京时间 YYYY-MM-DD
  timestamp?: number; // 下单时间戳，供分时图就近定位
  side: TradeSide;
  price: number;
  label?: string;
  placeTime?: string; // 买入/下单时间（ISO 或北京时间字符串）
  confirmTime?: string; // 确认时间/确认日期
}

export interface TradeOrder {
  orderId: string;
  market?: TradeMarket;
  code: string;
  name?: string;
  side: TradeSide;
  type?: TradeOrderType;
  price: number | null;
  quantity: number;
  filledQuantity: number;
  status:
    | "pending"
    | "submitted"
    | "partially_filled"
    | "filled"
    | "cancelled"
    | "rejected";
  message?: string;
  amount?: number;
  fee?: number;
  totalAmount?: number;
  placeDate?: string;
  confirmDate?: string;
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
  marketValue?: number;
  profit?: number;
}

export interface TradeAccount {
  mode: TradingMode;
  market?: TradeMarket;
  connected?: boolean;
  availableCash: number;
  frozenCash?: number;
  marketValue: number;
  totalAssets: number;
  initialCapital?: number;
  totalProfit?: number;
  positions: TradePosition[];
}

export interface TradingLogic {
  mode: TradingMode;
  label: string;
  getAccount(market: TradeMarket): Promise<TradeAccount>;
  placeOrder(request: TradeOrderRequest): Promise<TradeOrder>;
  cancelOrder(market: TradeMarket, orderId: string): Promise<TradeOrder>;
  listOrders(market: TradeMarket): Promise<TradeOrder[]>;
  deletePosition(market: TradeMarket, code: string): Promise<{ code: string; deleted: boolean }>;
}
