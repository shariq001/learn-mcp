import type { McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
} from "@modelcontextprotocol/ext-apps/server";
import orderFormHtml from "./generated/order-form.html?raw";
import ordersTableHtml from "./generated/orders-table.html?raw";
import salesChartHtml from "./generated/sales-chart.html?raw";
import taskStatusHtml from "./generated/task-status.html?raw";

export const WIDGET_URIS = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
} as const;

const MAX_WIDGET_PAYLOAD_CHARS = 120_000;

export function fitOrdersPayload<T>(rows: T[]): {
  rows: T[];
  truncated: number;
} {
  if (JSON.stringify(rows).length <= MAX_WIDGET_PAYLOAD_CHARS) {
    return { rows, truncated: 0 };
  }

  let end = rows.length;
  while (end > 1 && JSON.stringify(rows.slice(0, end)).length > MAX_WIDGET_PAYLOAD_CHARS) {
    end = Math.max(1, Math.floor(end * 0.8));
  }

  return {
    rows: rows.slice(0, end),
    truncated: rows.length - end,
  };
}

export function registerWidgetResources(server: McpServer): void {
  const widgetDefs = [
    {
      name: "Stockroom Orders Table",
      uri: WIDGET_URIS.ordersTable,
      description:
        "Interactive, filterable, sortable, and paginated table of company orders for list_orders.",
      html: ordersTableHtml,
    },
    {
      name: "Stockroom Sales Chart",
      uri: WIDGET_URIS.salesChart,
      description:
        "Interactive sales bar chart with Month/Product/Customer switcher for get_sales_summary.",
      html: salesChartHtml,
    },
    {
      name: "Stockroom Order Form",
      uri: WIDGET_URIS.orderForm,
      description:
        "Interactive order-entry form that calls create_order directly through the host.",
      html: orderFormHtml,
    },
    {
      name: "Stockroom Task Status",
      uri: WIDGET_URIS.taskStatus,
      description:
        "Live task progress and finished sales report viewer for generate_sales_report.",
      html: taskStatusHtml,
    },
  ] as const;

  for (const widget of widgetDefs) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      {
        description: widget.description,
        _meta: {
          ui: {
            csp: {},
          },
        },
      },
      async () => ({
        contents: [
          {
            uri: widget.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: widget.html,
          },
        ],
      }),
    );
  }
}
