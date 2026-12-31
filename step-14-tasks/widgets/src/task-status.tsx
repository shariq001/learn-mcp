import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { useMcpWidget } from "./use-mcp-app";

interface SalesReportSummary {
  year: number;
  totalOrders: number;
  totalRevenueCents: number;
  byMonth: Array<{ month: string; orders: number; revenueCents: number }>;
  byProduct: Array<{
    productId: string;
    productName: string;
    quantity: number;
    revenueCents: number;
  }>;
  byCustomer: Array<{
    customerId: string;
    customerName: string;
    orders: number;
    revenueCents: number;
  }>;
}

interface TaskStatusData {
  taskId?: string;
  runId?: string;
  year?: number;
  status: string;
  currentStep?: string;
  progressPercent?: number;
  statusMessage?: string | null;
  totalOrders?: number;
  totalRevenueCents?: number;
  summary?: SalesReportSummary | null;
  refusalReason?: string | null;
  errorMessage?: string | null;
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function isActiveStatus(status: string): boolean {
  return (
    status === "working" ||
    status === "running" ||
    status === "input_required" ||
    status === "waiting_approval"
  );
}

function TaskStatusApp() {
  const {
    isConnected,
    connectionError,
    data,
    setData,
    toolError,
    setToolError,
    callTool,
    safeInsets,
  } = useMcpWidget<TaskStatusData>("StockroomTaskStatus");

  const [refreshing, setRefreshing] = useState(false);
  const taskId = data?.taskId ?? data?.runId;
  const status = data?.status ?? "working";

  async function refreshStatus() {
    if (!taskId || refreshing) return;
    setRefreshing(true);
    setToolError(null);
    const res = await callTool<TaskStatusData>("get_report_status", {
      runId: taskId,
    });
    setRefreshing(false);
    if (res.error) {
      setToolError(res.error);
      return;
    }
    if (res.data) {
      setData(res.data);
    }
  }

  useEffect(() => {
    if (!isConnected || !taskId || !isActiveStatus(status)) return;
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [isConnected, taskId, status]);

  const progress = Math.min(100, Math.max(0, data?.progressPercent ?? (status === "completed" || status === "published" ? 100 : 5)));
  const summary = data?.summary;

  return (
    <main
      className="widget-shell"
      style={{
        paddingTop: safeInsets?.top || undefined,
        paddingBottom: safeInsets?.bottom || undefined,
      }}
    >
      <header className="widget-header">
        <div>
          <h1 className="widget-title">Sales Report Task</h1>
          <p className="widget-subtitle">
            {taskId ? `Task ${taskId}` : "Waiting for task handle..."}
          </p>
        </div>
        <div className="widget-actions">
          <span className="badge">{status}</span>
          {taskId && (
            <button
              type="button"
              className="btn-secondary"
              disabled={refreshing}
              onClick={() => void refreshStatus()}
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          )}
        </div>
      </header>

      {connectionError && (
        <div className="alert alert-error">{connectionError.message}</div>
      )}
      {toolError && <div className="alert alert-error">{toolError}</div>}

      <section className="card" style={{ marginBottom: "0.75rem" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: "0.85rem",
            marginBottom: "0.35rem",
          }}
        >
          <span>{data?.statusMessage ?? data?.currentStep ?? "Running..."}</span>
          <strong>{progress}%</strong>
        </div>
        <div
          style={{
            height: "8px",
            borderRadius: "999px",
            background: "rgba(128, 128, 128, 0.25)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              height: "100%",
              width: `${progress}%`,
              background:
                status === "cancelled" || status === "failed" || status === "refused"
                  ? "#dc2626"
                  : status === "input_required"
                    ? "#d97706"
                    : "#2563eb",
              transition: "width 250ms ease",
            }}
          />
        </div>
      </section>

      {(data?.refusalReason || data?.errorMessage) && (
        <div className="alert alert-error">
          {data.refusalReason ?? data.errorMessage}
        </div>
      )}

      {summary && (
        <section className="card">
          <h2 className="section-title" style={{ marginTop: 0 }}>
            {summary.year} Sales Report Summary
          </h2>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: "0.5rem",
              marginBottom: "0.75rem",
            }}
          >
            <div>
              <div className="widget-subtitle">Total Orders</div>
              <strong>{summary.totalOrders}</strong>
            </div>
            <div>
              <div className="widget-subtitle">Total Revenue</div>
              <strong>{formatCents(summary.totalRevenueCents)}</strong>
            </div>
          </div>

          {summary.byProduct.length > 0 && (
            <>
              <h3 className="section-title">Top Products</h3>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Qty</th>
                    <th>Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.byProduct.slice(0, 5).map((p) => (
                    <tr key={p.productId}>
                      <td>{p.productName}</td>
                      <td>{p.quantity}</td>
                      <td>{formatCents(p.revenueCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      )}
    </main>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <TaskStatusApp />
    </StrictMode>,
  );
}
