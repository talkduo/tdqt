// 模拟交易逻辑预留文件。
// 当前仅预留接口，后续在此实现虚拟资金、模拟撮合、持仓与委托记录等能力。

import type {
  TradeAccount,
  TradeOrder,
  TradeOrderRequest,
  TradingLogic,
} from "./types";

function notImplemented(action: string): never {
  throw new Error(`模拟交易逻辑尚未实现：${action}`);
}

export const simulatedTrading: TradingLogic = {
  mode: "sim",
  label: "模拟交易",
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
