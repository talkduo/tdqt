// 模拟交易逻辑。
// 股票市场使用 aaeddy/stock 规则，场外基金使用 liujiayii/fund-plan 规则，
// 具体记账、撮合与结算均在服务端 simTrading.ts 完成，这里负责调用模拟交易接口。

import { api } from "../api";
import type {
  TradeAccount,
  TradeMarket,
  TradeOrder,
  TradeOrderRequest,
  TradingLogic,
} from "./types";

export const simulatedTrading: TradingLogic = {
  mode: "sim",
  label: "模拟交易",

  async getAccount(market: TradeMarket): Promise<TradeAccount> {
    const result = await api.getTradeAccount(market, "sim");
    return result.account;
  },

  async placeOrder(request: TradeOrderRequest): Promise<TradeOrder> {
    const result = await api.placeTradeOrder({ ...request, mode: "sim" });
    return result.order;
  },

  async cancelOrder(market: TradeMarket, orderId: string): Promise<TradeOrder> {
    const result = await api.cancelTradeOrder(market, orderId, "sim");
    return result.order;
  },

  async listOrders(market: TradeMarket): Promise<TradeOrder[]> {
    const result = await api.listTradeOrders(market, "sim");
    return result.orders;
  },

  async deletePosition(
    market: TradeMarket,
    code: string
  ): Promise<{ code: string; deleted: boolean }> {
    return api.deleteTradePosition(market, code, "sim");
  },
};
