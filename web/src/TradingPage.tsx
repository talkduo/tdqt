import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";

import type { WatchItem } from "./api";
import { TradeExcelTransfer } from "./TradeExcelTransfer";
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
} from "./trading/types";

type TradingTab = "buy" | "sell" | "orders" | "history";

type TradingPageProps = {
  active: boolean;
  tradeMode: TradingMode;
  items: WatchItem[];
  selectedCode: string;
  onOpenChart: (code: string) => void;
  onOrderChanged?: () => void;
};

function isFundCode(code: string): boolean {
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

function formatSignedMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return `${value > 0 ? "+" : ""}${formatMoney(value)}`;
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatPrice(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  return value.toFixed(digits);
}

function formatShares(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  if (Math.abs(value - Math.round(value)) < 1e-6) {
    return String(Math.round(value));
  }
  return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

function formatTime(iso: string | undefined): string {
  if (!iso) {
    return "--";
  }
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

function toneClass(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) {
    return "flat";
  }
  return value > 0 ? "up" : "down";
}

function statusLabel(order: TradeOrder): string {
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

export function TradingPage({
  active,
  tradeMode,
  items,
  selectedCode,
  onOpenChart,
  onOrderChanged,
}: TradingPageProps) {
  const [market, setMarket] = useState<TradeMarket>(() =>
    isFundCode(selectedCode) ? "fund" : "stock"
  );
  const [tab, setTab] = useState<TradingTab>("buy");
  const [sideView, setSideView] = useState<"positions" | "history">("positions");
  const [targetCode, setTargetCode] = useState(selectedCode);
  const [account, setAccount] = useState<TradeAccount | null>(null);
  const [orders, setOrders] = useState<TradeOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [priceInput, setPriceInput] = useState("");
  const [quantityInput, setQuantityInput] = useState("");
  const [amountInput, setAmountInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [deletingCode, setDeletingCode] = useState<string | null>(null);
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(
    () => new Set()
  );
  const [positionCounts, setPositionCounts] = useState<Record<TradeMarket, number>>({
    stock: 0,
    fund: 0,
  });

  const logic = tradeMode === "real" ? realTrading : simulatedTrading;

  const { stockItems, fundItems } = useMemo(() => {
    const stocks = items.filter((item) => !isFundCode(item.code));
    const funds = items.filter((item) => isFundCode(item.code));
    return { stockItems: stocks, fundItems: funds };
  }, [items]);

  const targetItem =
    items.find((item) => item.code === targetCode) ?? null;

  // 进入交易页或行情页切换标的后，自动同步到对应市场与交易标的
  useEffect(() => {
    if (!active || !selectedCode) {
      return;
    }
    const desiredMarket: TradeMarket = isFundCode(selectedCode)
      ? "fund"
      : "stock";
    setMarket(desiredMarket);
    setTargetCode(selectedCode);
  }, [active, selectedCode]);

  // 手动切换市场时，自动选中该市场下的自选标的
  useEffect(() => {
    const list = items.filter((item) =>
      market === "fund" ? isFundCode(item.code) : !isFundCode(item.code)
    );
    setTargetCode((previous) => {
      if (previous && list.some((item) => item.code === previous)) {
        return previous;
      }
      const preferred =
        list.find((item) => item.code === selectedCode) ?? list[0] ?? null;
      return preferred?.code ?? "";
    });
  }, [items.length, market]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const item = items.find((entry) => entry.code === targetCode);
    setQuantityInput("");
    setAmountInput("");
    setError(null);
    setNotice(null);
    if (market === "stock") {
      const quotePrice = item?.quote?.now;
      setPriceInput(
        quotePrice !== undefined && quotePrice !== null && quotePrice > 0
          ? String(quotePrice)
          : ""
      );
    }
    // 切换标的时重置输入，避免沿用上一只股票的价格/数量
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetCode, market]);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
      }
      try {
        const otherMarket: TradeMarket = market === "stock" ? "fund" : "stock";
        const [nextAccount, nextOrders, otherAccount] = await Promise.all([
          logic.getAccount(market),
          logic.listOrders(market),
          logic.getAccount(otherMarket).catch(() => null),
        ]);
        setAccount(nextAccount);
        setOrders(nextOrders);
        setPositionCounts((prev) => ({
          stock:
            market === "stock"
              ? nextAccount.positions.length
              : otherAccount?.positions.length ?? prev.stock,
          fund:
            market === "fund"
              ? nextAccount.positions.length
              : otherAccount?.positions.length ?? prev.fund,
        }));
        setError(null);
      } catch (loadError) {
        if (!silent) {
          setError(
            loadError instanceof Error ? loadError.message : "加载交易数据失败"
          );
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [logic, market]
  );

  useEffect(() => {
    if (!active) {
      return;
    }
    void load();
  }, [active, load, tradeMode]);

  useEffect(() => {
    setSelectedOrderIds(new Set());
  }, [market, tradeMode]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = window.setInterval(() => {
      void load(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [active, load]);

  const pendingOrders = useMemo(
    () =>
      orders.filter(
        (order) =>
          order.status === "pending" ||
          order.status === "submitted" ||
          order.status === "partially_filled"
      ),
    [orders]
  );
  const historyOrders = useMemo(
    () =>
      tradeMode === "sim"
        ? orders.filter(
            (order) =>
              order.status !== "pending" &&
              order.status !== "submitted" &&
              order.status !== "partially_filled"
          )
        : orders,
    [orders, tradeMode]
  );
  const positions = account?.positions ?? [];
  const selectedPosition =
    positions.find((position) => position.code === targetCode) ?? null;
  const selectedOrders = useMemo(
    () => orders.filter((order) => selectedOrderIds.has(order.orderId)),
    [orders, selectedOrderIds]
  );

  const totalProfit = account?.totalProfit ?? 0;
  const initialCapital = account?.initialCapital ?? 0;
  const profitRate =
    initialCapital > 0 ? (totalProfit / initialCapital) * 100 : 0;
  const totalAssets = account?.totalAssets ?? 0;
  const availableCash = account?.availableCash ?? 0;
  const marketValue = account?.marketValue ?? 0;
  const frozenCash = account?.frozenCash ?? 0;
  const positionWeight =
    totalAssets > 0 ? (marketValue / totalAssets) * 100 : 0;
  const realConnected = account?.connected !== false;
  const canTrade = tradeMode === "sim";

  const estimated = useMemo(() => {
    if (market !== "stock") {
      return null;
    }
    const price = Number(priceInput);
    const quantity = Number(quantityInput);
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    ) {
      return null;
    }
    const amount = price * quantity;
    const commission = Math.max(amount * 0.0003, 5);
    return {
      amount,
      commission,
      buyTotal: amount + commission,
      sellIncome: amount - commission,
    };
  }, [market, priceInput, quantityInput]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }
    if (!canTrade) {
      setError("真实交易尚未接入，请切换到右上角「模拟交易」");
      return;
    }
    if (!targetItem || !targetCode) {
      setError("请先在行情或检索页添加自选股票/基金，再选择交易标的");
      return;
    }

    const side: TradeSide = tab === "sell" ? "sell" : "buy";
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
          mode: "sim",
          market: "stock",
          code: targetItem.code,
          name: targetItem.name,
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
          mode: "sim",
          market: "fund",
          code: targetItem.code,
          name: targetItem.name,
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
          mode: "sim",
          market: "fund",
          code: targetItem.code,
          name: targetItem.name,
          side: "sell",
          type: "market",
          quantity,
        });
      }

      if (order.status === "filled") {
        setNotice(
          `已成交：${order.side === "buy" ? "买入" : "卖出"} ${targetItem.name || displayCode(targetItem.code)}`
        );
        setTab("history");
      } else if (order.status === "pending") {
        setNotice(
          order.confirmDate
            ? `委托已提交，确认日 ${order.confirmDate}（场外基金按确认日净值撮合）`
            : order.message || "委托已提交，开市后成交"
        );
        setTab("orders");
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
    if (cancellingId || !canTrade) {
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

  function renderPositionCard(position: TradePosition) {
    const priceDigits = market === "fund" ? 4 : 2;
    const profit = position.profit ?? 0;
    const costAmount = position.quantity * position.costPrice;
    const profitPct = costAmount > 0 ? (profit / costAmount) * 100 : null;
    const marketPriceTone =
      Number.isFinite(position.marketPrice) &&
      Number.isFinite(position.costPrice) &&
      position.marketPrice !== position.costPrice
        ? position.marketPrice > position.costPrice
          ? "market-above-cost"
          : "market-below-cost"
        : undefined;
    const weight =
      totalAssets > 0 ? ((position.marketValue ?? 0) / totalAssets) * 100 : 0;

    return (
      <div className="trading-position-card" key={position.code}>
        <div className="trading-position-head">
          <button
            type="button"
            className="trading-position-name"
            title="在行情页查看图表"
            onClick={() => onOpenChart(position.code)}
          >
            <strong>{position.name}</strong>
            <span>{displayCode(position.code)}</span>
          </button>
          <div className="trading-position-actions">
            <div className="trading-position-pnl">
              <strong className={toneClass(profit)}>{formatSignedMoney(profit)}</strong>
              <span className={toneClass(profitPct)}>{formatPercent(profitPct)}</span>
            </div>
            <button
              type="button"
              className="text-btn warn"
              disabled={deletingCode === position.code}
              onClick={() => void handleDeletePosition(position)}
            >
              {deletingCode === position.code ? "删除中" : "删除"}
            </button>
          </div>
        </div>
        <div className="trading-position-grid">
          <div>
            <span>持仓数</span>
            <strong>{formatShares(position.quantity)}</strong>
          </div>
          <div>
            <span>占仓</span>
            <strong>{weight.toFixed(2)}%</strong>
          </div>
          <div>
            <span>市价</span>
            <strong className={marketPriceTone}>
              {formatPrice(position.marketPrice, priceDigits)}
            </strong>
          </div>
          <div>
            <span>可用数</span>
            <strong>{formatShares(position.availableQuantity)}</strong>
          </div>
          <div>
            <span>成本</span>
            <strong>{formatPrice(position.costPrice, priceDigits)}</strong>
          </div>
          <div>
            <span>市值</span>
            <strong>{formatMoney(position.marketValue ?? position.quantity * position.marketPrice)}</strong>
          </div>
        </div>
      </div>
    );
  }

  function toggleOrderSelection(orderId: string) {
    setSelectedOrderIds((previous) => {
      const next = new Set(previous);
      if (next.has(orderId)) {
        next.delete(orderId);
      } else {
        next.add(orderId);
      }
      return next;
    });
  }

  function toggleAllOrders(list: TradeOrder[]) {
    setSelectedOrderIds((previous) => {
      const next = new Set(previous);
      const allSelected =
        list.length > 0 && list.every((order) => next.has(order.orderId));
      for (const order of list) {
        if (allSelected) {
          next.delete(order.orderId);
        } else {
          next.add(order.orderId);
        }
      }
      return next;
    });
  }

  function renderOrdersTable(list: TradeOrder[]) {
    if (list.length === 0) {
      return (
        <div className="trading-empty">
          {tradeMode === "real" ? "暂无真实交易记录" : "暂无历史交易记录"}
        </div>
      );
    }

    return (
      <div className="trading-table-wrap">
        <table className="trade-table trading-table">
          <thead>
            <tr>
              <th className="trade-select-col">
                <input
                  type="checkbox"
                  aria-label="全选当前列表"
                  checked={
                    list.length > 0 &&
                    list.every((order) => selectedOrderIds.has(order.orderId))
                  }
                  onChange={() => toggleAllOrders(list)}
                />
              </th>
              <th>时间</th>
              <th>名称/代码</th>
              <th>方向</th>
              <th>成交价/净值</th>
              <th>数量</th>
              <th>金额</th>
              <th>费用</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {list.map((order) => (
              <tr key={order.orderId}>
                <td className="trade-select-col">
                  <input
                    type="checkbox"
                    aria-label="选择该交易记录"
                    checked={selectedOrderIds.has(order.orderId)}
                    onChange={() => toggleOrderSelection(order.orderId)}
                  />
                </td>
                <td>{formatTime(order.createdAt)}</td>
                <td>
                  {order.name || displayCode(order.code)}
                  <span className="trade-subcode">{displayCode(order.code)}</span>
                </td>
                <td className={order.side === "buy" ? "up" : "down"}>
                  {order.side === "buy" ? "买入" : "卖出"}
                </td>
                <td>
                  {order.price !== null && order.price !== undefined
                    ? formatPrice(order.price, market === "fund" ? 4 : 2)
                    : order.confirmDate ?? "--"}
                </td>
                <td>
                  {order.quantity > 0
                    ? formatShares(order.quantity)
                    : order.side === "buy" && order.amount !== undefined
                      ? `${formatMoney(order.amount)} 元`
                      : "--"}
                </td>
                <td>
                  {order.amount !== undefined
                    ? `${formatMoney(order.amount)} 元`
                    : "--"}
                </td>
                <td>
                  {order.fee !== undefined ? `${formatMoney(order.fee)} 元` : "--"}
                </td>
                <td title={order.message ?? ""}>{statusLabel(order)}</td>
                <td>
                  {order.status === "pending" && canTrade ? (
                    <button
                      type="button"
                      className="text-btn"
                      disabled={cancellingId === order.orderId}
                      onClick={() => void handleCancel(order)}
                    >
                      {cancellingId === order.orderId ? "撤单中" : "撤单"}
                    </button>
                  ) : (
                    "--"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const formDisabled = submitting || !targetItem || !canTrade;
  const formSide: TradeSide = tab === "sell" ? "sell" : "buy";

  return (
    <div className="trading-page">
      <div className="trading-scroll">
        <div className="trading-header">
          <div>
            <h2>交易</h2>
            <p className="trading-subtitle">
              当前：{tradeMode === "sim" ? "模拟交易" : "真实交易"}（右上角切换）
              · 模拟与真实交易数据独立存储
            </p>
          </div>
          <div className="trading-header-actions">
            <span className="trading-market-label">交易市场</span>
            <div className="segmented" role="group" aria-label="交易市场">
              <button
                type="button"
                className={market === "stock" ? "active" : undefined}
                onClick={() => setMarket("stock")}
              >
                股票（{positionCounts.stock}）
              </button>
              <button
                type="button"
                className={market === "fund" ? "active" : undefined}
                onClick={() => setMarket("fund")}
              >
                场外基金（{positionCounts.fund}）
              </button>
            </div>
            <button
              type="button"
              className="btn small"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? "刷新中" : "刷新"}
            </button>
          </div>
        </div>

        {!(tradeMode === "real" && (tab === "buy" || tab === "sell")) && (
          <TradeExcelTransfer
            tradeMode={tradeMode}
            market={market}
            orders={orders}
            selectedOrders={selectedOrders}
            onClearSelection={() => setSelectedOrderIds(new Set())}
            onChanged={() => {
              onOrderChanged?.();
              void load(true);
            }}
          />
        )}

        <section className="trading-summary">
          <div className="trading-summary-profit">
            <span>总收益(元)</span>
            <strong className={toneClass(totalProfit)}>
              {formatSignedMoney(totalProfit)}
            </strong>
            <div className={`trading-profit-rate ${toneClass(profitRate)}`}>
              {profitRate > 0 ? "+" : ""}
              {profitRate.toFixed(2)}%
            </div>
          </div>
          <div className="trading-summary-stats">
            <div>
              <span>总资产(元)</span>
              <strong>{formatMoney(totalAssets)}</strong>
            </div>
            <div>
              <span>可用资金(元)</span>
              <strong>{formatMoney(availableCash)}</strong>
            </div>
            <div>
              <span>持仓市值(元)</span>
              <strong>{formatMoney(marketValue)}</strong>
            </div>
            <div>
              <span>初始本金(元)</span>
              <strong>{formatMoney(initialCapital)}</strong>
            </div>
            {frozenCash > 0 && (
              <div>
                <span>在途冻结(元)</span>
                <strong>{formatMoney(frozenCash)}</strong>
              </div>
            )}
          </div>
        </section>

        {tradeMode !== "real" && (
          <div className="trading-tabs" role="tablist" aria-label="交易操作">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "buy"}
              className={tab === "buy" ? "active" : undefined}
              onClick={() => setTab("buy")}
            >
              买入
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "sell"}
              className={tab === "sell" ? "active" : undefined}
              onClick={() => setTab("sell")}
            >
              卖出
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "orders"}
              className={tab === "orders" ? "active" : undefined}
              onClick={() => setTab("orders")}
            >
              委托 <em>{pendingOrders.length}</em>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={tab === "history" ? "active" : undefined}
              onClick={() => setTab("history")}
            >
              历史交易记录 <em>{historyOrders.length}</em>
            </button>
          </div>
        )}

        {error && (
          <div className="inline-error" role="alert">
            <span>{error}</span>
          </div>
        )}
        {notice && <div className="trading-notice">{notice}</div>}

        <div className="trading-grid">
          <section className="trading-workspace">
            {(tab === "buy" || tab === "sell") &&
              (tradeMode === "real" ? (
                <div className="trading-form trading-real-import-panel">
                  <div className="trading-section-head">
                    <h3>图片 / 文档导入</h3>
                    <span>
                      真实交易数据与模拟交易完全隔离；上传成交截图或导入 Excel 文档，先预览修正，确认后锁定并标记到图表
                    </span>
                  </div>
                  <TradeScreenshotImport
                    onChanged={() => {
                      void load();
                      onOrderChanged?.();
                    }}
                  />
                  <TradeExcelTransfer
                    tradeMode={tradeMode}
                    market={market}
                    orders={orders}
                    selectedOrders={selectedOrders}
                    onClearSelection={() => setSelectedOrderIds(new Set())}
                    onChanged={() => {
                      onOrderChanged?.();
                      void load(true);
                    }}
                  />
                </div>
              ) : (
              <form className="trading-form" onSubmit={handleSubmit}>
                <div className="trading-section-head">
                  <h3>
                    {tab === "buy" ? "买入" : "卖出"} ·{" "}
                    {market === "stock" ? "股票" : "场外基金"}
                  </h3>
                  <span>
                    {market === "stock"
                      ? "佣金万3最低5元 · 100股整数倍 · 挂单随机撮合（买价越高越快、急跌卖盘难成交）"
                      : "T+1 净值确认 · FIFO 阶梯赎回费"}
                  </span>
                </div>

                <label className="trade-field">
                  <span>交易标的</span>
                  <select
                    value={targetItem ? targetCode : ""}
                    onChange={(event) => {
                      const nextCode = event.target.value;
                      const nextMarket: TradeMarket = isFundCode(nextCode)
                        ? "fund"
                        : "stock";
                      if (nextMarket !== market) {
                        setMarket(nextMarket);
                      }
                      setTargetCode(nextCode);
                    }}
                    disabled={items.length === 0}
                    aria-label="交易标的"
                  >
                    {!targetItem && (
                      <option value="" disabled>
                        {items.length === 0
                          ? "暂无自选标的"
                          : "请选择交易标的"}
                      </option>
                    )}
                    {stockItems.length > 0 && (
                      <optgroup label="股票">
                        {stockItems.map((item) => (
                          <option key={item.code} value={item.code}>
                            {item.name}（{displayCode(item.code)}）
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {fundItems.length > 0 && (
                      <optgroup label="场外基金">
                        {fundItems.map((item) => (
                          <option key={item.code} value={item.code}>
                            {item.name}（{displayCode(item.code)}）
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>

                {!targetItem && (
                  <div className="trade-hint">
                    当前市场暂无自选标的，请先在「行情」或「检索」页添加自选
                    {market === "stock" ? "股票" : "场外基金"}。
                  </div>
                )}

                {targetItem && (
                  <div className="trade-hint">
                    最新{market === "fund" ? "净值" : "价"}{" "}
                    <b>
                      {formatPrice(
                        targetItem.quote?.now,
                        market === "fund" ? 4 : 2
                      )}
                    </b>
                    {selectedPosition && (
                      <>
                        {" "}
                        · 持仓 {formatShares(selectedPosition.quantity)} · 可用{" "}
                        {formatShares(selectedPosition.availableQuantity)}
                      </>
                    )}
                  </div>
                )}

                {market === "stock" ? (
                  <>
                    <label className="trade-field">
                      <span>委托价格</span>
                      <input
                        value={priceInput}
                        onChange={(event) => setPriceInput(event.target.value)}
                        inputMode="decimal"
                        placeholder="如 24.16"
                        aria-label="委托价格"
                        disabled={!canTrade}
                      />
                    </label>
                    <label className="trade-field">
                      <span>数量（股）</span>
                      <input
                        value={quantityInput}
                        onChange={(event) =>
                          setQuantityInput(event.target.value)
                        }
                        inputMode="numeric"
                        placeholder="100 的整数倍"
                        aria-label="股票数量"
                        disabled={!canTrade}
                      />
                    </label>
                    <div className="trade-hint">
                      {estimated
                        ? `金额 ${formatMoney(estimated.amount)} 元 · 佣金 ${formatMoney(estimated.commission)} 元 · ${
                            formSide === "buy" ? "需付" : "实收"
                          } ${formatMoney(
                            formSide === "buy"
                              ? estimated.buyTotal
                              : estimated.sellIncome
                          )} 元`
                        : "输入价格与 100 整数倍股数后估算金额"}
                    </div>
                  </>
                ) : formSide === "buy" ? (
                  <>
                    <label className="trade-field">
                      <span>申购金额（元）</span>
                      <input
                        value={amountInput}
                        onChange={(event) => setAmountInput(event.target.value)}
                        inputMode="decimal"
                        placeholder="最低 10 元"
                        aria-label="申购金额"
                        disabled={!canTrade}
                      />
                    </label>
                    <div className="trade-hint">
                      15:00 前下单按当日净值确认，之后顺延下一交易日；下单立即冻结现金，内扣法计算申购费（当前默认申购费率 0%）。
                    </div>
                  </>
                ) : (
                  <>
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
                        disabled={!canTrade}
                      />
                    </label>
                    <div className="trade-hint">
                      赎回按 FIFO 消耗份额批次，持有期阶梯费率：&lt;7天 1.5%、&lt;1年 0.5%、&lt;2年 0.25%、≥2年 0。
                    </div>
                  </>
                )}

                <div className="trade-form-actions">
                  <button
                    type="submit"
                    className={`btn ${formSide === "buy" ? "primary" : ""}`}
                    disabled={formDisabled}
                  >
                    {submitting
                      ? "提交中"
                      : `${formSide === "buy" ? "买入" : "卖出"}${
                          market === "fund" ? "（净值撮合）" : ""
                        }`}
                  </button>
                </div>
              </form>
              ))}

            {tradeMode !== "real" && tab === "orders" && (
              <div className="trading-panel">
                <div className="trading-section-head">
                  <h3>委托</h3>
                  <span>{pendingOrders.length} 笔待处理</span>
                </div>
                {renderOrdersTable(pendingOrders)}
              </div>
            )}

            {tradeMode !== "real" && tab === "history" && (
              <div className="trading-panel">
                <div className="trading-section-head">
                  <h3>历史交易记录</h3>
                  <span>{historyOrders.length} 笔</span>
                </div>
                {renderOrdersTable(historyOrders)}
              </div>
            )}
          </section>

          <section className="trading-positions">
            <div className="trading-section-head trading-side-head">
              {tradeMode === "real" ? (
                <div className="segmented" role="tablist" aria-label="持仓与历史切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideView === "positions"}
                    className={sideView === "positions" ? "active" : undefined}
                    onClick={() => setSideView("positions")}
                  >
                    持仓 ({positions.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideView === "history"}
                    className={sideView === "history" ? "active" : undefined}
                    onClick={() => setSideView("history")}
                  >
                    历史交易记录 ({historyOrders.length})
                  </button>
                </div>
              ) : (
                <h3>持仓 ({positions.length})</h3>
              )}
              <span>
                {tradeMode === "real" && sideView === "history"
                  ? "勾选记录后可导出选中项"
                  : `总仓位: ${realConnected ? positionWeight.toFixed(2) : "0.00"}%`}
              </span>
            </div>
            {tradeMode === "real" && sideView === "history" ? (
              <div className="trading-panel trading-history-panel">
                {renderOrdersTable(historyOrders)}
              </div>
            ) : positions.length > 0 ? (
              <div className="trading-position-list">
                {positions.map(renderPositionCard)}
              </div>
            ) : (
              <div className="trading-empty">
                {tradeMode === "real"
                  ? "暂无真实持仓"
                  : loading
                    ? "正在加载持仓..."
                    : "暂无持仓"}
              </div>
            )}
          </section>
        </div>

        <div className="trading-disclaimer">
          {tradeMode === "sim"
            ? "模拟交易数据仅为模拟操作，非真实交易数据；所有信息仅供参考，不构成投资建议。 模拟模式下行情图表将标记模拟盘买入/卖出位置。"
            : "真实交易数据来自手动记录或截图/表格识别导入，仅用于本地记录与展示，不构成投资建议。 真实交易数据与模拟数据隔离存储；导入的买入订单会标记在行情图表上。"}
        </div>
      </div>
    </div>
  );
}
