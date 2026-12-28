import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { useMcpWidget } from "./use-mcp-app";

interface OrderRow {
  order_id: string;
  order_date: string;
  customer_id: string;
  customer_name: string;
  item_count: number;
  order_total: string;
}

interface OrdersPageData {
  organizationId: string;
  orders: OrderRow[];
  hasMore: boolean;
  nextCursor: string | null;
  truncated?: number;
}

function OrdersTableApp() {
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
  } = useMcpWidget<OrdersPageData>("StockroomOrdersTable");

  const [filter, setFilter] = useState("");
  const [sortBy, setSortBy] = useState<"date_desc" | "total_desc">("date_desc");
  const [loadingMore, setLoadingMore] = useState(false);

  const filteredOrders = useMemo(() => {
    const rows = data?.orders ?? [];
    const q = filter.trim().toLowerCase();
    const matching = q
      ? rows.filter(
          (r) =>
            r.order_id.toLowerCase().includes(q) ||
            r.customer_name.toLowerCase().includes(q) ||
            r.customer_id.toLowerCase().includes(q),
        )
      : rows;

    return [...matching].sort((a, b) => {
      if (sortBy === "total_desc") {
        return Number(b.order_total) - Number(a.order_total);
      }
      return b.order_date.localeCompare(a.order_date);
    });
  }, [data, filter, sortBy]);

  async function handleNextPage() {
    if (!data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setToolError(null);
    const res = await callTool<OrdersPageData>("list_orders", {
      ...(toolInput ?? {}),
      cursor: data.nextCursor,
    });
    setLoadingMore(false);
    if (res.error) {
      setToolError(res.error);
      return;
    }
    if (res.data) {
      setData(res.data);
    }
  }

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
          <h1 className="sr-title">Orders</h1>
          <p className="sr-subtitle">
            {data
              ? `Showing ${filteredOrders.length} of ${data.orders.length} loaded orders`
              : isConnected
                ? "Waiting for order results..."
                : "Connecting to host..."}
          </p>
        </div>
        {data?.organizationId && (
          <span className="sr-badge">Org: {data.organizationId}</span>
        )}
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

      {data?.truncated && data.truncated > 0 ? (
        <div className="sr-badge">
          Payload trimmed to {data.orders.length} rows to fit chat limits.
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          type="search"
          className="sr-input"
          style={{ flex: "1 1 180px" }}
          placeholder="Filter by order ID or customer..."
          aria-label="Filter loaded orders"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select
          className="sr-select"
          style={{ width: "auto", minWidth: 150 }}
          aria-label="Sort orders"
          value={sortBy}
          onChange={(e) =>
            setSortBy(e.target.value as "date_desc" | "total_desc")
          }
        >
          <option value="date_desc">Newest first</option>
          <option value="total_desc">Highest total</option>
        </select>
      </div>

      <div className="sr-table-wrap">
        <table className="sr-table" aria-label="Company orders">
          <thead>
            <tr>
              <th scope="col">Order ID</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col" className="sr-num">
                Units
              </th>
              <th scope="col" className="sr-num">
                Total
              </th>
            </tr>
          </thead>
          <tbody>
            {!data ? (
              <tr>
                <td colSpan={5} style={{ textAlign: "center", padding: 20 }}>
                  Loading orders...
                </td>
              </tr>
            ) : filteredOrders.length === 0 ? (
              <tr>
                <td colSpan={5} style={{ textAlign: "center", padding: 20 }}>
                  No matching orders found.
                </td>
              </tr>
            ) : (
              filteredOrders.map((order) => (
                <tr key={order.order_id}>
                  <td>
                    <code>{order.order_id}</code>
                  </td>
                  <td>{order.order_date}</td>
                  <td>
                    {order.customer_name}{" "}
                    <span className="sr-subtitle">({order.customer_id})</span>
                  </td>
                  <td className="sr-num">{order.item_count}</td>
                  <td className="sr-num">${order.order_total}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {data?.hasMore && data.nextCursor && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="sr-btn sr-btn-primary"
            onClick={handleNextPage}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading..." : "Next page"}
          </button>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTableApp />
  </StrictMode>,
);
