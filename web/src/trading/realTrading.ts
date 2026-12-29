// 真实交易逻辑预留文件。
// 当前仅预留接口，后续在此对接真实券商/交易通道的账户、委托、撤单等能力。

import type {
  TradeAccount,
  TradeOrder,
  TradeOrderRequest,
  TradingLogic,
} from "./types";

function notImplemented(action: string): never {
  throw new Error(`真实交易逻辑尚未实现：${action}`);
}

export const realTrading: TradingLogic = {
  mode: "real",
  label: "真实交易",
  async getAccount(): Promise<TradeAccount> {
    return notImplemented("getAccount");
  },
  async placeOrder(_request: TradeOrderRequest): Promise<TradeOrder> {
    return notImplemented("placeOrder");
  },
  async cancelOrder(_orderId: string): Promise<TradeOrder> {
    return notImplemented("cancelOrder");
  },
  async listOrders(): Promise<TradeOrder[]> {
    return notImplemented("listOrders");
  },
};
