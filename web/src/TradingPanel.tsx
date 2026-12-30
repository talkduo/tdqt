import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";

import type { WatchItem } from "./api";
import { TradeScreenshotImport } from "./TradeScreenshotImport";
import { realTrading } from "./trading/realTrading";
import { simulatedTrading } from "./trading/simulatedTrading";
import type {
  TradeAccount,
  TradeMarket,
  TradeOrder,
  TradePosition,
  TradeSide,
  TradingMode,
  TradingLogic,
} from "./trading/types";

type TradingPanelProps = {
  tradeMode: TradingMode;
  selectedItem: WatchItem | null;
  market: TradeMarket;
  onClose: () => void;
  onCollapse?: () => void;
  onOrderChanged?: () => void;
};

function isOffExchangeFundCode(code: string): boolean {
  return code.startsWith("OF");
}

function displayCode(code: string): string {
  return code.startsWith("OF") ? code.slice(2) : code;
}

function formatMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return value.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatPrice(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return value.toFixed(digits);
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function positionTone(value: number | null | undefined): string | undefined {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return undefined;
  }
  return value > 0 ? "up" : "down";
}

function formatShares(value: number): string {
  if (!Number.isFinite(value)) {
    return "--";
  }
  if (Math.abs(value - Math.round(value)) < 1e-6) {
    return String(Math.round(value));
  }
  return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) {
    return iso;
  }
  return date.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function orderStatusLabel(order: TradeOrder): string {
  switch (order.status) {
    case "pending":
      return "待确认";
    case "submitted":
      return "已提交";
    case "partially_filled":
      return "部分成交";
    case "filled":
      return "已成交";
    case "cancelled":
      return "已撤单";
    case "rejected":
      return "失败";
    default:
      return order.status;
  }
}

function getTradingLogic(mode: TradingMode): TradingLogic {
  return mode === "real" ? realTrading : simulatedTrading;
}

export function TradingPanel({
  tradeMode,
  selectedItem,
  market,
  onClose,
  onCollapse,
  onOrderChanged,
}: TradingPanelProps) {
  const [account, setAccount] = useState<TradeAccount | null>(null);
  const [orders, setOrders] = useState<TradeOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [side, setSide] = useState<TradeSide>("buy");
  const [priceInput, setPriceInput] = useState("");
  const [quantityInput, setQuantityInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [deletingCode, setDeletingCode] = useState<string | null>(null);

  const logic = getTradingLogic(tradeMode);
  const selectedCode = selectedItem?.code ?? "";
  const selectedIsFund =
    market === "fund" && isOffExchangeFundCode(selectedCode);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }

      try {
        const response = await logic.getAccount(market);
        setAccount(response);
        const orderResult = await logic.listOrders(market);
        setOrders(orderResult);
        setError(null);
      } catch (loadError) {
        if (!silent) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : tradeMode === "real"
                ? "加载真实交易账户失败"
                : "加载模拟交易账户失败"
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [logic, market, tradeMode]
  );

  useEffect(() => {
    setError(null);
    setNotice(null);
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void load(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    setError(null);
    setNotice(null);
    setQuantityInput("");
    setAmountInput("");
    if (market === "stock") {
      const quotePrice = selectedItem?.quote?.now;
      setPriceInput(
        quotePrice !== undefined && quotePrice !== null && quotePrice > 0
          ? String(quotePrice)
          : ""
      );
    }
    // 切换标的时按当前行情重置价格，避免沿用上一只股票的输入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCode, market]);

  const selectedPosition = useMemo(
    () => account?.positions.find((position) => position.code === selectedCode) ?? null,
    [account, selectedCode]
  );

  const estimated = useMemo(() => {
    if (market !== "stock") {
      return null;
    }
    const price = Number(priceInput);
    const quantity = Number(quantityInput);
    if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      return null;
    }
    const amount = price * quantity;
    const commission = Math.max(amount * 0.0003, 5);
    return {
      amount,
      commission,
      total: side === "buy" ? amount + commission : amount - commission,
    };
  }, [market, priceInput, quantityInput, side]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitting || tradeMode !== "sim") {
      return;
    }
    if (!selectedItem || !selectedCode) {
      setError("请先在左侧选择要交易的股票或基金");
      return;
    }

    setSubmitting(true);
    setError(null);
    setNotice(null);

    try {
      let order: TradeOrder;

      if (market === "stock") {
        const price = Number(priceInput);
        const quantity = Number(quantityInput);

        if (!Number.isFinite(price) || price <= 0) {
          throw new Error("请输入大于 0 的委托价格");
        }
        if (!Number.isInteger(quantity) || quantity <= 0 || quantity % 100 !== 0) {
          throw new Error("股票数量必须为 100 的整数倍");
        }

        order = await logic.placeOrder({
          market: "stock",
          code: selectedCode,
          name: selectedItem.name,
          side,
          type: "market",
          price,
          quantity,
        });
      } else if (side === "buy") {
        const amount = Number(amountInput);

        if (!Number.isFinite(amount) || amount < 10) {
          throw new Error("申购金额不能低于 10 元");
        }

        order = await logic.placeOrder({
          market: "fund",
          code: selectedCode,
          name: selectedItem.name,
          side: "buy",
          type: "market",
          amount,
        });
      } else {
        const quantity = Number(quantityInput);

        if (!Number.isFinite(quantity) || quantity <= 0) {
          throw new Error("请输入大于 0 的赎回份额");
        }

        order = await logic.placeOrder({
          market: "fund",
          code: selectedCode,
          name: selectedItem.name,
          side: "sell",
          type: "market",
          quantity,
        });
      }

      if (order.status === "filled") {
        setNotice(
          `已成交：${order.side === "buy" ? "买入" : "卖出"} ${selectedItem.name || displayCode(selectedCode)}`
        );
      } else if (order.status === "pending") {
        setNotice(
          order.confirmDate
            ? `委托已提交，确认日 ${order.confirmDate}（${market === "fund" ? "按确认日净值撮合" : "待成交"}）`
            : order.message || "委托已提交，开市后成交"
        );
      } else {
        setNotice(order.message || "委托已提交");
      }

      if (market === "fund" && side === "buy") {
        setAmountInput("");
      } else {
        setQuantityInput("");
      }

      onOrderChanged?.();
      await load(true);
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : "委托提交失败"
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(order: TradeOrder) {
    if (cancellingId || tradeMode !== "sim") {
      return;
    }
    setCancellingId(order.orderId);
    setError(null);
    setNotice(null);
    try {
      const cancelled = await logic.cancelOrder(market, order.orderId);
      setNotice(
        cancelled.side === "buy" ? "已撤单，冻结资金已退回" : "已撤单"
      );
      onOrderChanged?.();
      await load(true);
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : "撤单失败");
    } finally {
      setCancellingId(null);
    }
  }

  async function handleDeletePosition(position: TradePosition) {
    if (deletingCode) {
      return;
    }
    const label = `${position.name || displayCode(position.code)}（${displayCode(position.code)}）`;
    const hint =
      tradeMode === "real"
        ? "删除后将同时移除该持仓对应的真实交易记录和图表标记，且不可恢复。"
        : "删除后按持仓成本退回可用资金并移除该持仓批次，且不可恢复。";
    if (!window.confirm(`确定删除持仓 ${label} 吗？\n${hint}`)) {
      return;
    }
    setDeletingCode(position.code);
    setError(null);
    setNotice(null);
    try {
      await logic.deletePosition(market, position.code);
      setNotice(`已删除持仓：${label}`);
      onOrderChanged?.();
      await load(true);
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : "删除持仓失败"
      );
    } finally {
      setDeletingCode(null);
    }
  }

  const ruleLabel =
    market === "fund"
      ? "场外基金规则：liujiayii/fund-plan · 初始 500 万 · T+1 净值确认 · FIFO 阶梯赎回费"
      : "股票规则：aaeddy/stock · 初始 10 万 · 佣金万3最低5元 · 100股整数倍 · 挂单随机撮合";

  return (
    <section className="trade-panel" aria-label="交易面板">
      <div className="trade-panel-head">
        <div className="trade-panel-title">
          <strong>
            {tradeMode === "sim" ? "模拟交易" : "真实交易"} ·{" "}
            {market === "fund" ? "场外基金" : "股票"}
          </strong>
          <span className="trade-panel-rule">{ruleLabel}</span>
        </div>
        <div className="trade-panel-head-actions">
          <button
            type="button"
            className="text-btn"
            title="收起到右侧"
            onClick={onCollapse ?? onClose}
          >
            收起
          </button>
          <button
            type="button"
            className="text-btn"
            title="关闭交易侧边栏"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>

      <>
          <div className="trade-account-row">
            {account ? (
              <>
                <div className="trade-account-stat">
                  <span>总资产</span>
                  <strong>{formatMoney(account.totalAssets)}</strong>
                </div>
                <div className="trade-account-stat">
                  <span>可用资金</span>
                  <strong>{formatMoney(account.availableCash)}</strong>
                </div>
                <div className="trade-account-stat">
                  <span>持仓市值</span>
                  <strong>{formatMoney(account.marketValue)}</strong>
                </div>
                {(account.frozenCash ?? 0) > 0 && (
                  <div className="trade-account-stat">
                    <span>在途冻结</span>
                    <strong>{formatMoney(account.frozenCash)}</strong>
                  </div>
                )}
                <div className="trade-account-stat">
                  <span>总盈亏</span>
                  <strong
                    className={
                      (account.totalProfit ?? 0) > 0
                        ? "up"
                        : (account.totalProfit ?? 0) < 0
                          ? "down"
                          : ""
                    }
                  >
                    {formatMoney(account.totalProfit)}
                  </strong>
                </div>
                <div className="trade-account-stat">
                  <span>初始本金</span>
                  <strong>{formatMoney(account.initialCapital)}</strong>
                </div>
              </>
            ) : (
              <span className="trade-panel-muted">
                {loading ? "正在加载账户..." : "暂无账户数据"}
              </span>
            )}
          </div>

          <div className="trade-body">
            {tradeMode === "real" && (
              <>
                <TradeScreenshotImport
                  compact
                  onChanged={() => {
                    void load();
                    onOrderChanged?.();
                  }}
                />
              </>
            )}
            <form
              className="trade-form"
              onSubmit={handleSubmit}
              style={tradeMode === "real" ? { display: "none" } : undefined}
            >
              <div className="trade-form-head">
                <div className="trade-form-target">
                  {selectedItem ? (
                    <>
                      <strong>{selectedItem.name}</strong>
                      <span>{displayCode(selectedCode)}</span>
                    </>
                  ) : (
                    <span className="trade-panel-muted">
                      请选择左侧自选股票或基金
                    </span>
                  )}
                </div>
                <div className="segmented trade-side-switch" role="group" aria-label="买卖方向">
                  <button
                    type="button"
                    className={side === "buy" ? "active" : undefined}
                    onClick={() => setSide("buy")}
                  >
                    买入
                  </button>
                  <button
                    type="button"
                    className={side === "sell" ? "active" : undefined}
                    onClick={() => setSide("sell")}
                  >
                    卖出
                  </button>
                </div>
              </div>

              {market === "stock" ? (
                <div className="trade-form-fields">
                  <label className="trade-field">
                    <span>委托价格</span>
                    <input
                      value={priceInput}
                      onChange={(event) => setPriceInput(event.target.value)}
                      inputMode="decimal"
                      placeholder="如 24.16"
                      aria-label="委托价格"
                    />
                  </label>
                  <label className="trade-field">
                    <span>数量（股）</span>
                    <input
                      value={quantityInput}
                      onChange={(event) => setQuantityInput(event.target.value)}
                      inputMode="numeric"
                      placeholder="100 的整数倍"
                      aria-label="股票数量"
                    />
                  </label>
                  <div className="trade-estimate">
                    {estimated ? (
                      <>
                        金额 {formatMoney(estimated.amount)} 元 · 佣金{" "}
                        {formatMoney(estimated.commission)} 元 ·{" "}
                        {side === "buy" ? "需付" : "实收"}{" "}
                        {formatMoney(estimated.total)} 元
                      </>
                    ) : (
                      "输入价格与 100 整数倍股数后估算金额"
                    )}
                  </div>
                  {side === "sell" && selectedPosition && (
                    <div className="trade-hint">
                      当前持仓 {formatShares(selectedPosition.quantity)} 股，可卖{" "}
                      {formatShares(selectedPosition.availableQuantity)} 股
                    </div>
                  )}
                </div>
              ) : selectedIsFund ? (
                <div className="trade-form-fields">
                  {side === "buy" ? (
                    <label className="trade-field">
                      <span>申购金额（元）</span>
                      <input
                        value={amountInput}
                        onChange={(event) => setAmountInput(event.target.value)}
                        inputMode="decimal"
                        placeholder="最低 10 元"
                        aria-label="申购金额"
                      />
                    </label>
                  ) : (
                    <label className="trade-field">
                      <span>赎回份额（份）</span>
                      <input
                        value={quantityInput}
                        onChange={(event) =>
                          setQuantityInput(event.target.value)
                        }
                        inputMode="decimal"
                        placeholder={
                          selectedPosition
                            ? `可用 ${formatShares(selectedPosition.availableQuantity)} 份`
                            : "输入赎回份额"
                        }
                        aria-label="赎回份额"
                      />
                    </label>
                  )}
                  <div className="trade-hint">
                    {side === "buy"
                      ? "15:00 前下单按当日净值确认，之后顺延下一交易日；买入立即冻结现金，内扣法计算申购费。"
                      : "赎回按 FIFO 消耗份额批次，持有期阶梯费率：<7天 1.5%、<1年 0.5%、<2年 0.25%、≥2年 0。"}
                  </div>
                  {selectedPosition && (
                    <div className="trade-hint">
                      当前持有 {formatShares(selectedPosition.quantity)} 份，可用{" "}
                      {formatShares(selectedPosition.availableQuantity)} 份
                    </div>
                  )}
                </div>
              ) : (
                <div className="trade-hint">
                  该标的为场内基金/股票，请按股票规则交易；场外基金（OF 开头）使用基金净值规则。
                </div>
              )}

              <div className="trade-form-actions">
                <button
                  type="submit"
                  className={`btn small ${side === "buy" ? "primary" : ""}`}
                  disabled={submitting || !selectedItem}
                >
                  {submitting
                    ? "提交中"
                    : `${side === "buy" ? "买入" : "卖出"}${market === "fund" && selectedIsFund ? "（净值撮合）" : ""}`}
                </button>
                {error && (
                  <span className="trade-message error">{error}</span>
                )}
                {notice && (
                  <span className="trade-message">{notice}</span>
                )}
              </div>
            </form>

            <div className="trade-lists">
              <div className="trade-list-block">
                <div className="trade-list-title">
                  持仓
                  <span>{account?.positions.length ?? 0}</span>
                </div>
                {account && account.positions.length > 0 ? (
                  <div className="trade-table-wrap">
                    <table className="trade-table">
                      <thead>
                        <tr>
                          <th>名称/代码</th>
                          <th>数量</th>
                          <th>可用</th>
                          <th>成本</th>
                          <th>现价</th>
                          <th>市值</th>
                          <th>涨幅</th>
                          <th>盈亏</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {account.positions.map((position) => {
                          const profit = position.profit ?? 0;
                          const costAmount = position.quantity * position.costPrice;
                          const profitPct =
                            costAmount > 0 ? (profit / costAmount) * 100 : null;
                          const marketPriceTone =
                            Number.isFinite(position.marketPrice) &&
                            Number.isFinite(position.costPrice) &&
                            position.marketPrice !== position.costPrice
                              ? position.marketPrice > position.costPrice
                                ? "market-above-cost"
                                : "market-below-cost"
                              : undefined;
                          return (
                          <tr
                            key={position.code}
                            className={
                              position.code === selectedCode ? "active" : undefined
                            }
                          >
                            <td title={`${position.name} ${position.code}`}>
                              {position.name}
                              <span className="trade-subcode">
                                {displayCode(position.code)}
                              </span>
                            </td>
                            <td>{formatShares(position.quantity)}</td>
                            <td>{formatShares(position.availableQuantity)}</td>
                            <td>
                              {formatPrice(
                                position.costPrice,
                                market === "fund" ? 4 : 2
                              )}
                            </td>
                            <td className={marketPriceTone}>
                              {formatPrice(
                                position.marketPrice,
                                market === "fund" ? 4 : 2
                              )}
                            </td>
                            <td>{formatMoney(position.marketValue ?? position.quantity * position.marketPrice)}</td>
                            <td className={positionTone(profitPct)}>
                              {formatPercent(profitPct)}
                            </td>
                            <td className={positionTone(profit)}>
                              {formatMoney(profit)}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="text-btn warn"
                                disabled={deletingCode === position.code}
                                onClick={() => void handleDeletePosition(position)}
                              >
                                {deletingCode === position.code ? "删除中" : "删除"}
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="trade-panel-muted">
                    {loading ? "加载中..." : "暂无持仓"}
                  </div>
                )}
              </div>

              <div className="trade-list-block">
                <div className="trade-list-title">
                  委托记录
                  <span>{orders.length}</span>
                </div>
                {orders.length > 0 ? (
                  <div className="trade-table-wrap">
                    <table className="trade-table">
                      <thead>
                        <tr>
                          <th>时间</th>
                          <th>名称/代码</th>
                          <th>方向</th>
                          <th>价格/金额</th>
                          <th>数量</th>
                          <th>费用</th>
                          <th>状态</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.map((order) => (
                          <tr key={order.orderId}>
                            <td>{formatTime(order.createdAt)}</td>
                            <td title={`${order.name ?? ""} ${order.code}`}>
                              {order.name || displayCode(order.code)}
                              <span className="trade-subcode">
                                {displayCode(order.code)}
                              </span>
                            </td>
                            <td className={order.side === "buy" ? "up" : "down"}>
                              {order.side === "buy" ? "买入" : "卖出"}
                            </td>
                            <td>
                              {order.price !== null && order.price !== undefined
                                ? formatPrice(order.price, market === "fund" ? 4 : 2)
                                : order.amount !== undefined
                                  ? `${formatMoney(order.amount)} 元`
                                  : "--"}
                            </td>
                            <td>
                              {order.quantity > 0
                                ? formatShares(order.quantity)
                                : order.amount !== undefined
                                  ? `${formatMoney(order.amount)} 元`
                                  : "--"}
                            </td>
                            <td>
                              {order.fee !== undefined
                                ? formatMoney(order.fee)
                                : "--"}
                            </td>
                            <td title={order.message ?? order.confirmDate ?? ""}>
                              {orderStatusLabel(order)}
                              {order.status === "pending" && order.confirmDate
                                ? ` ${order.confirmDate.slice(5)}`
                                : ""}
                            </td>
                            <td>
                              {order.status === "pending" ? (
                                <button
                                  type="button"
                                  className="text-btn"
                                  disabled={cancellingId === order.orderId}
                                  onClick={() => void handleCancel(order)}
                                >
                                  {cancellingId === order.orderId
                                    ? "撤单中"
                                    : "撤单"}
                                </button>
                              ) : (
                                "-"
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="trade-panel-muted">
                    {loading ? "加载中..." : "暂无委托记录"}
                  </div>
                )}
              </div>
            </div>
          </div>
      </>
    </section>
  );
}
