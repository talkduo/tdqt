import { useRef, useState, type ChangeEvent } from "react";

import {
  api,
  type RealFundImportPreviewOrder,
  type RealImportConfirmResult,
  type RealStockImportPreviewOrder,
} from "./api";
import { TradeImportPreview } from "./TradeImportPreview";

type TradeScreenshotImportProps = {
  market?: "stock" | "fund" | "auto";
  compact?: boolean;
  onChanged?: () => void;
};

type PreviewState =
  | {
      market: "stock";
      warnings: string[];
      skipped: number;
      orders: RealStockImportPreviewOrder[];
    }
  | {
      market: "fund";
      warnings: string[];
      skipped: number;
      orders: RealFundImportPreviewOrder[];
    }
  | null;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("截图读取失败"));
      }
    };
    reader.onerror = () => reject(new Error("截图读取失败"));
    reader.readAsDataURL(file);
  });
}

function getInitialFundRate(): string {
  try {
    const saved = window.localStorage.getItem("tdqt.realFundPurchaseRate");
    if (saved !== null && Number.isFinite(Number(saved))) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }
  return "0";
}

function buildConfirmMessage(
  market: "stock" | "fund",
  result: RealImportConfirmResult
): string {
  if (market === "fund") {
    const totalFee = result.orders.reduce((sum, order) => sum + (order.fee ?? 0), 0);
    const totalShares = result.orders.reduce(
      (sum, order) => sum + (order.shares ?? 0),
      0
    );
    const parts = [`已确认并锁定导入 ${result.imported} 笔基金申购`];
    if (result.imported > 0) {
      parts.push(`确认合计 ${totalShares.toFixed(2)} 份`);
      parts.push(`申购费合计 ${totalFee.toFixed(2)} 元`);
    }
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

  const parts = [`已确认并锁定导入 ${result.imported} 笔买入订单`];
  if (result.skipped > 0) {
    parts.push(`跳过重复 ${result.skipped} 笔`);
  }
  if (result.addedWatchlist > 0) {
    parts.push(`已自动加入自选 ${result.addedWatchlist} 只`);
  }
  if (result.warnings.length > 0) {
    parts.push(result.warnings[0]);
  }
  return parts.join("，");
}

export function TradeScreenshotImport({
  market = "auto",
  compact = false,
  onChanged,
}: TradeScreenshotImportProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [ratePercent, setRatePercent] = useState(getInitialFundRate);
  const [preview, setPreview] = useState<PreviewState>(null);
  const [previewKey, setPreviewKey] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function handleRateChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.target.value;
    setRatePercent(value);
    try {
      window.localStorage.setItem("tdqt.realFundPurchaseRate", value);
    } catch {
      // 忽略本地存储不可用的情况
    }
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setError("请选择 PNG、JPG 或 WebP 图片");
      setMessage(null);
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("截图过大，请压缩到 8MB 以内后重试");
      setMessage(null);
      return;
    }

    let purchaseRate = 0;
    if (market !== "stock") {
      const parsed = Number(ratePercent);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10) {
        setError("申购费率请输入 0–10 之间的百分比数值");
        setMessage(null);
        return;
      }
      purchaseRate = parsed;
    }

    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const result = await api.previewRealImportImage(
        market,
        dataUrl,
        purchaseRate
      );
      if (result.market === "fund") {
        setPreview({
          market: "fund",
          warnings: result.warnings,
          skipped: result.skipped,
          orders: result.orders,
        });
      } else {
        setPreview({
          market: "stock",
          warnings: result.warnings,
          skipped: result.skipped,
          orders: result.orders,
        });
      }
      setPreviewKey((value) => value + 1);
    } catch (previewError) {
      setPreview(null);
      setError(
        previewError instanceof Error ? previewError.message : "截图识别失败"
      );
    } finally {
      setBusy(false);
    }
  }

  function cancelPreview() {
    setPreview(null);
    setError(null);
    setMessage(null);
  }

  const hasPreview = preview !== null;

  return (
    <div className={`trade-import${compact ? " compact" : ""}`}>
      <div className="trade-import-actions">
        <button
          type="button"
          className="btn small primary"
          disabled={busy || hasPreview}
          onClick={() => inputRef.current?.click()}
        >
          {busy
            ? "AI 识别中..."
            : market === "fund"
              ? "上传基金成交截图识别"
              : market === "stock"
                ? "上传股票成交截图识别"
                : "上传股票/基金成交截图识别"}
        </button>
        {market !== "stock" && (
          <label className="trade-import-rate">
            基金申购费率(%)
            <input
              type="number"
              min="0"
              max="10"
              step="0.01"
              value={ratePercent}
              disabled={busy || hasPreview}
              onChange={handleRateChange}
            />
          </label>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="trade-import-file"
          onChange={(event) => void handleFileChange(event)}
        />
        <span className="trade-import-hint">
          {market === "fund"
            ? "上传基金交易记录截图（包含基金名称、买入金额与时间），先识别预览并可手动修正，确认后才写入并锁定不可更改；自动剔除交易关闭记录，C 类份额默认 0 申购费。"
            : market === "stock"
              ? "上传券商委托/成交列表截图，由 AI 识别价格、时间、数量、名称与代码，先预览并可手动修正，确认后才写入并锁定不可更改（需先配置支持图像识别的 AI 模型）。"
              : "统一上传股票或场外基金成交截图，AI 自动判断类型并识别数据；先预览并可手动修正，确认后才写入并锁定不可更改。基金按申购费率估算份额，C 类默认 0 费率，自动剔除交易关闭记录。"}
        </span>
      </div>

      {preview && preview.market === "stock" && (
        <TradeImportPreview
          key={`stock-${previewKey}`}
          market="stock"
          initialOrders={preview.orders}
          warnings={preview.warnings}
          skipped={preview.skipped}
          onCancel={cancelPreview}
          onConfirm={async (orders) => {
            const result = await api.confirmRealImport("stock", orders);
            setMessage(buildConfirmMessage("stock", result));
            setPreview(null);
            setError(null);
            onChanged?.();
          }}
        />
      )}

      {preview && preview.market === "fund" && (
        <TradeImportPreview
          key={`fund-${previewKey}`}
          market="fund"
          initialOrders={preview.orders}
          warnings={preview.warnings}
          skipped={preview.skipped}
          onCancel={cancelPreview}
          onConfirm={async (orders) => {
            const result = await api.confirmRealImport("fund", orders);
            setMessage(buildConfirmMessage("fund", result));
            setPreview(null);
            setError(null);
            onChanged?.();
          }}
        />
      )}

      {message && <div className="trade-import-message">{message}</div>}
      {error && (
        <div className="trade-import-message error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
