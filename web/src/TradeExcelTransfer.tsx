import { useRef, useState, type ChangeEvent } from "react";

import {
  api,
  type RealFundImportPreviewOrder,
  type RealImportConfirmResult,
  type RealStockImportPreviewOrder,
} from "./api";
import { TradeImportPreview } from "./TradeImportPreview";
import { exportOrdersToExcel, parseOrdersExcelFile } from "./tradeExcel";
import type {
  TradeMarket,
  TradeOrder,
  TradingMode,
} from "./trading/types";

type TradeExcelTransferProps = {
  tradeMode: TradingMode;
  market: TradeMarket;
  orders: TradeOrder[];
  selectedOrders: TradeOrder[];
  onClearSelection?: () => void;
  onChanged?: () => void;
};

type PreviewBatch =
  | {
      key: number;
      market: "stock";
      warnings: string[];
      skipped: number;
      orders: RealStockImportPreviewOrder[];
    }
  | {
      key: number;
      market: "fund";
      warnings: string[];
      skipped: number;
      orders: RealFundImportPreviewOrder[];
    };

function getSavedFundRate(): number {
  try {
    const parsed = Number(
      window.localStorage.getItem("tdqt.realFundPurchaseRate") ?? "0"
    );
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(10, parsed) : 0;
  } catch {
    return 0;
  }
}

function confirmSummary(market: "stock" | "fund", result: RealImportConfirmResult) {
  const parts = [
    `已确认并锁定导入 ${result.imported} 笔${market === "fund" ? "基金申购" : "股票买入"}`,
  ];
  if (result.skipped > 0) {
    parts.push(`跳过 ${result.skipped} 笔（重复/无效）`);
  }
  if (result.addedWatchlist > 0) {
    parts.push(`已自动加入自选 ${result.addedWatchlist} 只`);
  }
  if (result.warnings.length > 0) {
    parts.push(result.warnings[0]);
  }
  return parts.join("，");
}

export function TradeExcelTransfer({
  tradeMode,
  market,
  orders,
  selectedOrders,
  onClearSelection,
  onChanged,
}: TradeExcelTransferProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const batchKeyRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [previews, setPreviews] = useState<PreviewBatch[]>([]);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleExportAll() {
    setError(null);
    setNotice(null);
    try {
      exportOrdersToExcel(orders, market, tradeMode);
      setNotice(`已导出全部 ${orders.length} 笔交易记录（Excel）`);
    } catch (exportError) {
      setError(
        exportError instanceof Error ? exportError.message : "导出 Excel 失败"
      );
    }
  }

  function handleExportSelected() {
    setError(null);
    setNotice(null);
    if (selectedOrders.length === 0) {
      setError("请先在交易记录表格中勾选要导出的记录");
      return;
    }
    try {
      exportOrdersToExcel(selectedOrders, market, tradeMode);
      setNotice(`已导出选中 ${selectedOrders.length} 笔交易记录（Excel）`);
      onClearSelection?.();
    } catch (exportError) {
      setError(
        exportError instanceof Error ? exportError.message : "导出 Excel 失败"
      );
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      setError("请选择 .xlsx 或 .xls 格式的 Excel 文件");
      setNotice(null);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    setPreviews([]);
    setParseWarnings([]);
    try {
      const parsed = await parseOrdersExcelFile(file);
      const batches: PreviewBatch[] = [];
      const purchaseRate = getSavedFundRate();

      if (parsed.stockRows.length > 0) {
        const result = await api.previewRealImportRows(
          "stock",
          parsed.stockRows
        );
        if (result.market === "stock") {
          batches.push({
            key: (batchKeyRef.current += 1),
            market: "stock",
            warnings: result.warnings,
            skipped: result.skipped,
            orders: result.orders,
          });
        }
      }

      if (parsed.fundRows.length > 0) {
        const result = await api.previewRealImportRows(
          "fund",
          parsed.fundRows,
          purchaseRate
        );
        if (result.market === "fund") {
          batches.push({
            key: (batchKeyRef.current += 1),
            market: "fund",
            warnings: result.warnings,
            skipped: result.skipped,
            orders: result.orders,
          });
        }
      }

      setParseWarnings(parsed.warnings);
      setPreviews(batches);
      setNotice("Excel 已解析，请在下方预览中修正并确认导入");
    } catch (previewError) {
      setError(
        previewError instanceof Error
          ? previewError.message
          : "解析 Excel 失败"
      );
    } finally {
      setBusy(false);
    }
  }

  function removeBatch(marketToRemove: "stock" | "fund", key: number) {
    setPreviews((list) =>
      list.filter(
        (batch) => !(batch.market === marketToRemove && batch.key === key)
      )
    );
  }

  return (
    <div className="trade-excel-transfer">
      <div className="trade-excel-actions">
        <span className="trade-excel-title">交易记录 Excel</span>
        <button
          type="button"
          className="btn small"
          disabled={orders.length === 0}
          onClick={handleExportAll}
        >
          导出全部{orders.length > 0 ? `（${orders.length}）` : ""}
        </button>
        <button
          type="button"
          className="btn small"
          disabled={selectedOrders.length === 0}
          onClick={handleExportSelected}
        >
          导出选中{selectedOrders.length > 0 ? `（${selectedOrders.length}）` : ""}
        </button>
        {tradeMode === "real" && (
          <>
            <button
              type="button"
              className="btn small primary"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              {busy ? "解析中..." : "导入 Excel"}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="trade-import-file"
              onChange={(event) => void handleFileChange(event)}
            />
          </>
        )}
        <span className="trade-excel-hint">
          支持全部导出或勾选历史/委托记录后导出；真实交易导入 Excel 会先进入预览，确认后锁定写入。
        </span>
      </div>

      {parseWarnings.length > 0 && (
        <div className="trade-import-preview-warnings">
          {parseWarnings.map((warning, index) => (
            <span key={index}>{warning}</span>
          ))}
        </div>
      )}

      {previews.map((batch) =>
        batch.market === "stock" ? (
          <TradeImportPreview
            key={`excel-stock-${batch.key}`}
            market="stock"
            initialOrders={batch.orders}
            warnings={batch.warnings}
            skipped={batch.skipped}
            onCancel={() => removeBatch("stock", batch.key)}
            onConfirm={async (rowOrders) => {
              const result = await api.confirmRealImport("stock", rowOrders);
              setNotice(confirmSummary("stock", result));
              setError(null);
              removeBatch("stock", batch.key);
              onChanged?.();
            }}
          />
        ) : (
          <TradeImportPreview
            key={`excel-fund-${batch.key}`}
            market="fund"
            initialOrders={batch.orders}
            warnings={batch.warnings}
            skipped={batch.skipped}
            onCancel={() => removeBatch("fund", batch.key)}
            onConfirm={async (rowOrders) => {
              const result = await api.confirmRealImport("fund", rowOrders);
              setNotice(confirmSummary("fund", result));
              setError(null);
              removeBatch("fund", batch.key);
              onChanged?.();
            }}
          />
        )
      )}

      {notice && <div className="trade-import-message">{notice}</div>}
      {error && (
        <div className="trade-import-message error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
