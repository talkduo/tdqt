// 真实交易逻辑预留文件。
// 读取路径已按 mode=real 对接独立 real_* 表，与模拟交易数据隔离；
// 下单/撤单待对接真实券商通道后再实现。

import { api } from "../api";
import type {
  TradeAccount,
  TradeMarket,
  TradeOrder,
  TradeOrderRequest,
  TradingLogic,
} from "./types";

function notImplemented(action: string): never {
  throw new Error(`真实交易尚未接入：${action}`);
}

export const realTrading: TradingLogic = {
  mode: "real",
  label: "真实交易",

  async getAccount(market: TradeMarket): Promise<TradeAccount> {
    const result = await api.getTradeAccount(market, "real");
    return result.account;
  },

  async placeOrder(_request: TradeOrderRequest): Promise<TradeOrder> {
    return notImplemented("下单");
  },

  async cancelOrder(
    _market: TradeMarket,
    _orderId: string
  ): Promise<TradeOrder> {
    return notImplemented("撤单");
  },

  async listOrders(market: TradeMarket): Promise<TradeOrder[]> {
    const result = await api.listTradeOrders(market, "real");
    return result.orders;
  },

  async deletePosition(
    market: TradeMarket,
    code: string
  ): Promise<{ code: string; deleted: boolean }> {
    return api.deleteTradePosition(market, code, "real");
  },
};
