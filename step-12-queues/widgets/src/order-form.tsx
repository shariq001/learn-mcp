import { FormEvent, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { useMcpWidget } from "./use-mcp-app";

interface OrderLineInput {
  productId: string;
  quantity: number;
}

interface OrderFormInitialData {
  organizationId?: string;
  prefill?: {
    customerId?: string;
    orderDate?: string;
    items?: OrderLineInput[];
  };
  order?: {
    orderId: string;
    orderDate: string;
    customerId: string;
    customerName: string;
    orderTotal: string;
    items: Array<{
      productId: string;
      productName: string;
      quantity: number;
      unitPrice: string;
    }>;
  };
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function OrderFormApp() {
  const {
    isConnected,
    connectionError,
    data,
    toolError,
    setToolError,
    callTool,
    sendMessage,
    safeInsets,
  } = useMcpWidget<OrderFormInitialData>("StockroomOrderForm");

  const [customerId, setCustomerId] = useState("cust-001");
  const [orderDate, setOrderDate] = useState(todayUtc);
  const [items, setItems] = useState<OrderLineInput[]>([
    { productId: "prod-001", quantity: 1 },
  ]);
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] =
    useState<OrderFormInitialData["order"] | null>(null);

  useEffect(() => {
    if (data?.prefill) {
      if (data.prefill.customerId) setCustomerId(data.prefill.customerId);
      if (data.prefill.orderDate) setOrderDate(data.prefill.orderDate);
      if (data.prefill.items && data.prefill.items.length > 0) {
        setItems(data.prefill.items);
      }
    }
    if (data?.order) {
      setCreatedOrder(data.order);
    }
  }, [data]);

  function updateItem(index: number, patch: Partial<OrderLineInput>) {
    setItems((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    );
  }

  function addItemRow() {
    setItems((prev) => [...prev, { productId: "", quantity: 1 }]);
  }

  function removeItemRow(index: number) {
    setItems((prev) => prev.filter((_, idx) => idx !== index));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setToolError(null);

    const trimmedCustomer = customerId.trim();
    if (!trimmedCustomer) {
      setToolError("Customer ID is required.");
      return;
    }

    const cleanedItems = items.map((item) => ({
      productId: item.productId.trim(),
      quantity: Number(item.quantity),
    }));

    if (cleanedItems.some((item) => !item.productId || item.quantity < 1)) {
      setToolError("Each line item needs a product ID and quantity >= 1.");
      return;
    }

    const uniqueProducts = new Set(cleanedItems.map((i) => i.productId));
    if (uniqueProducts.size !== cleanedItems.length) {
      setToolError(
        "Each product ID may appear only once per order; combine quantities instead.",
      );
      return;
    }

    setSubmitting(true);
    const res = await callTool<{ order: OrderFormInitialData["order"] }>(
      "create_order",
      {
        customerId: trimmedCustomer,
        orderDate,
        items: cleanedItems,
      },
    );
    setSubmitting(false);

    if (res.error) {
      setToolError(res.error);
      return;
    }

    if (res.data?.order) {
      setCreatedOrder(res.data.order);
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
          <h1 className="sr-title">New Order</h1>
          <p className="sr-subtitle">
            {isConnected
              ? "Submits create_order directly through the host as your signed-in company."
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

      {createdOrder ? (
        <section className="sr-card" aria-label="Created order confirmation">
          <div className="sr-success" style={{ marginBottom: 12 }}>
            Created order <strong>{createdOrder.orderId}</strong> for{" "}
            {createdOrder.customerName} on {createdOrder.orderDate} — Total: $
            {createdOrder.orderTotal}
          </div>
          <ul style={{ margin: "0 0 12px", paddingLeft: 18 }}>
            {createdOrder.items.map((item) => (
              <li key={item.productId}>
                {item.productName} ({item.productId}) × {item.quantity} @ $
                {item.unitPrice}
              </li>
            ))}
          </ul>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="sr-btn sr-btn-primary"
              onClick={() =>
                sendMessage(
                  `I just created order ${createdOrder.orderId} for ${createdOrder.customerName} ($${createdOrder.orderTotal}).`,
                )
              }
            >
              Send summary to chat
            </button>
            <button
              type="button"
              className="sr-btn"
              onClick={() => {
                setCreatedOrder(null);
                setToolError(null);
              }}
            >
              Create another order
            </button>
          </div>
        </section>
      ) : (
        <form className="sr-card" onSubmit={handleSubmit}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
              gap: 10,
              marginBottom: 12,
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="sr-subtitle">Customer ID</span>
              <input
                type="text"
                className="sr-input"
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                placeholder="cust-001"
                required
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="sr-subtitle">Order Date</span>
              <input
                type="date"
                className="sr-input"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
                required
              />
            </label>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="sr-subtitle">Line Items</span>
            {items.map((item, idx) => (
              <div
                key={idx}
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 90px auto",
                  gap: 8,
                  alignItems: "center",
                }}
              >
                <input
                  type="text"
                  className="sr-input"
                  aria-label={`Product ID for line ${idx + 1}`}
                  value={item.productId}
                  onChange={(e) =>
                    updateItem(idx, { productId: e.target.value })
                  }
                  placeholder="prod-001"
                  required
                />
                <input
                  type="number"
                  className="sr-input"
                  aria-label={`Quantity for line ${idx + 1}`}
                  min={1}
                  max={10000}
                  value={item.quantity}
                  onChange={(e) =>
                    updateItem(idx, {
                      quantity: Number.parseInt(e.target.value, 10) || 1,
                    })
                  }
                  required
                />
                <button
                  type="button"
                  className="sr-btn"
                  onClick={() => removeItemRow(idx)}
                  disabled={items.length <= 1}
                  aria-label={`Remove line ${idx + 1}`}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: 8,
              marginTop: 14,
              flexWrap: "wrap",
            }}
          >
            <button type="button" className="sr-btn" onClick={addItemRow}>
              + Add item
            </button>
            <button
              type="submit"
              className="sr-btn sr-btn-primary"
              disabled={submitting || !isConnected}
            >
              {submitting ? "Creating..." : "Create order"}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderFormApp />
  </StrictMode>,
);
