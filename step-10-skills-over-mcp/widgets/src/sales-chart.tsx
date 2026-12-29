import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { useMcpWidget } from "./use-mcp-app";

type GroupBy = "month" | "product" | "customer";

interface SummaryRow {
  key: string;
  label: string;
  orders: number;
  units_sold: number;
  revenue: string;
}

interface SalesSummaryData {
  organizationId: string;
  groupBy: GroupBy;
  totals: {
    total_orders: number;
    total_units: number;
    total_revenue: string;
  };
  rows: SummaryRow[];
}

function SalesChartApp() {
  const {
    isConnected,
    connectionError,
    data,
    setData,
    toolError,
    setToolError,
    toolInput,
    callTool,
    safeInsets,
  } = useMcpWidget<SalesSummaryData, { dateFrom?: string; dateTo?: string; limit?: number }>(
    "StockroomSalesChart",
  );

  const [switching, setSwitching] = useState(false);

  async function switchGroup(groupBy: GroupBy) {
    if (switching || data?.groupBy === groupBy) return;
    setSwitching(true);
    setToolError(null);
    const res = await callTool<SalesSummaryData>("get_sales_summary", {
      groupBy,
      ...(toolInput?.dateFrom ? { dateFrom: toolInput.dateFrom } : {}),
      ...(toolInput?.dateTo ? { dateTo: toolInput.dateTo } : {}),
      limit: toolInput?.limit ?? 12,
    });
    setSwitching(false);
    if (res.error) {
      setToolError(res.error);
      return;
    }
    if (res.data) {
      setData(res.data);
    }
  }

  const rows = data?.rows ?? [];
  const maxRevenue = Math.max(
    1,
    ...rows.map((r) => Number.parseFloat(r.revenue) || 0),
  );

  return (
    <main
      className="sr-shell"
      style={
        safeInsets
          ? {
              paddingTop: Math.max(14, safeInsets.top),
              paddingBottom: Math.max(14, safeInsets.bottom),
            }
          : undefined
      }
    >
      <header className="sr-header">
        <div>
          <h1 className="sr-title">Sales Summary</h1>
          <p className="sr-subtitle">
            {data
              ? `Grouped by ${data.groupBy} • ${data.totals.total_orders} orders • ${data.totals.total_units} units • $${data.totals.total_revenue}`
              : isConnected
                ? "Waiting for sales summary..."
                : "Connecting to host..."}
          </p>
        </div>
        <div style={{ display: "flex", gap: 6 }} role="group" aria-label="Group sales by">
          {(["month", "product", "customer"] as const).map((dim) => (
            <button
              key={dim}
              type="button"
              className={`sr-btn ${data?.groupBy === dim ? "sr-btn-primary" : ""}`}
              disabled={switching}
              onClick={() => switchGroup(dim)}
            >
              {dim === "month" ? "Month" : dim === "product" ? "Product" : "Customer"}
            </button>
          ))}
        </div>
      </header>

      {connectionError && (
        <div className="sr-error" role="alert">
          Host connection error: {connectionError.message}
        </div>
      )}

      {toolError && (
        <div className="sr-error" role="alert">
          {toolError}
        </div>
      )}

      <section className="sr-card" aria-label="Revenue bar chart">
        {!data ? (
          <p className="sr-subtitle">Loading chart...</p>
        ) : rows.length === 0 ? (
          <p className="sr-subtitle">No sales data in this range.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {rows.map((row) => {
              const rev = Number.parseFloat(row.revenue) || 0;
              const pct = Math.max(2, Math.round((rev / maxRevenue) * 100));
              return (
                <div
                  key={row.key}
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      gap: 8,
                      fontSize: 13,
                    }}
                  >
                    <span style={{ fontWeight: 500 }}>{row.label}</span>
                    <span className="sr-num">
                      ${row.revenue} ({row.orders} orders, {row.units_sold} units)
                    </span>
                  </div>
                  <div
                    style={{
                      height: 10,
                      borderRadius: 999,
                      background: "var(--sr-border)",
                      overflow: "hidden",
                    }}
                    aria-hidden="true"
                  >
                    <div
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        background: "var(--sr-accent)",
                        borderRadius: 999,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChartApp />
  </StrictMode>,
);
