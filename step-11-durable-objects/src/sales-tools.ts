import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { CallerContext } from "./auth";
import { forTenant } from "./db";
import { enforceWriteRateLimit } from "./user-state";
import { WIDGET_URIS, fitOrdersPayload } from "./widgets/index";

export interface OrderLineInput {
  productId: string;
  quantity: number;
}

export interface CreateOrderInput {
  customerId: string;
  orderDate?: string;
  items: OrderLineInput[];
}

export interface CreatedOrderLine {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: string;
}

export interface CreatedOrder {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  items: CreatedOrderLine[];
  orderTotal: string;
}

export type CreateOrderOutcome =
  | { ok: true; order: CreatedOrder }
  | { ok: false; message: string };

/**
 * Validate customer and products and insert a new order + line items in Neon
 * inside a single tenant-scoped transaction. Shared by `create_order` and
 * `submit_draft`.
 */
export async function createOrderInNeon(
  caller: CallerContext,
  { customerId, orderDate, items }: CreateOrderInput,
): Promise<CreateOrderOutcome> {
  const effectiveDate = orderDate ?? new Date().toISOString().slice(0, 10);

  return forTenant(caller, async (client) => {
    const customerRes = await client.query<{
      customer_id: string;
      name: string;
    }>(
      `SELECT customer_id, name
       FROM public.customers
       WHERE org_id = $1 AND customer_id = $2;`,
      [caller.orgId, customerId],
    );

    if (customerRes.rows.length === 0) {
      return { ok: false as const, message: "Customer not found." };
    }

    const productIds = items.map((i) => i.productId);
    const productsRes = await client.query<{
      product_id: string;
      name: string;
      catalog_price: string;
    }>(
      `SELECT product_id, name, catalog_price::text AS catalog_price
       FROM public.products
       WHERE org_id = $1 AND product_id = ANY($2::text[]);`,
      [caller.orgId, productIds],
    );

    const productMap = new Map(
      productsRes.rows.map((p) => [p.product_id, p]),
    );
    const missingProduct = productIds.find((id) => !productMap.has(id));
    if (missingProduct) {
      return {
        ok: false as const,
        message: `Product not found: ${missingProduct}.`,
      };
    }

    const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
       VALUES ($1, $2, $3, $4::date);`,
      [caller.orgId, orderId, customerId, effectiveDate],
    );

    const lineResults: CreatedOrderLine[] = [];
    let totalCents = 0;

    for (const item of items) {
      const product = productMap.get(item.productId)!;
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5::numeric);`,
        [
          caller.orgId,
          orderId,
          item.productId,
          item.quantity,
          product.catalog_price,
        ],
      );
      totalCents +=
        Math.round(Number(product.catalog_price) * 100) * item.quantity;
      lineResults.push({
        productId: item.productId,
        productName: product.name,
        quantity: item.quantity,
        unitPrice: product.catalog_price,
      });
    }

    return {
      ok: true as const,
      order: {
        orderId,
        orderDate: effectiveDate,
        customerId,
        customerName: customerRes.rows[0]!.name,
        items: lineResults,
        orderTotal: (totalCents / 100).toFixed(2),
      },
    };
  });
}

const SCHEMA_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "top_order_months",
  "product_catalog_summary",
  "recent_orders",
] as const;

type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

const DESIGNS_COMPARISONS = [
  "top_products",
  "customer_city_drift",
  "order_totals_integrity",
] as const;

const describeSchemaInputSchema = z.object({
  table: z
    .enum(["all", ...SCHEMA_TABLES])
    .default("all")
    .describe(
      "Table to inspect ('customers', 'categories', 'products', 'orders', 'order_items'), or 'all' for the full 3NF sales schema.",
    ),
});

const answerQuestionInputSchema = z.object({
  question: z
    .enum(BUSINESS_QUESTIONS)
    .describe(
      "Named business question to answer using fixed, parameterized SQL scoped to the signed-in company.",
    ),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit cannot exceed 50 rows.")
    .default(10)
    .describe("Maximum number of rows to return (1–50). Defaults to 10."),
});

const compareDesignsInputSchema = z.object({
  comparison: z
    .enum(DESIGNS_COMPARISONS)
    .default("top_products")
    .describe(
      "Which comparison to run between staging.flat_sales and the 3NF tables: 'top_products' (multi-product cells), 'customer_city_drift' (repeated customer city), or 'order_totals_integrity' (line counts and totals).",
    ),
});

interface QuestionSpec {
  title: string;
  sql: string;
  usesLimit: boolean;
}

const QUESTION_SPECS: Record<BusinessQuestion, QuestionSpec> = {
  monthly_revenue: {
    title: "Monthly Revenue",
    sql: `SELECT
            to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
            COUNT(DISTINCT o.order_id)::int AS orders,
            SUM(oi.quantity)::int AS units_sold,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
          FROM public.orders o
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY date_trunc('month', o.order_date)
          ORDER BY month ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  top_products: {
    title: "Top Products by Revenue",
    sql: `SELECT
            p.product_id,
            p.name AS product_name,
            c.name AS category,
            SUM(oi.quantity)::int AS units_sold,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
          FROM public.order_items oi
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN public.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1
          GROUP BY p.product_id, p.name, c.name
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  best_customers: {
    title: "Best Customers by Total Spend",
    sql: `SELECT
            cu.customer_id,
            cu.name AS customer_name,
            cu.city,
            COUNT(DISTINCT o.order_id)::int AS orders,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total_spend
          FROM public.customers cu
          JOIN public.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC, cu.name ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  revenue_by_category: {
    title: "Revenue by Category",
    sql: `SELECT
            c.name AS category,
            COUNT(DISTINCT p.product_id)::int AS products,
            SUM(oi.quantity)::int AS units_sold,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
          FROM public.categories c
          JOIN public.products p
            ON p.org_id = c.org_id AND p.category_id = c.category_id
          JOIN public.order_items oi
            ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          WHERE c.org_id = $1
          GROUP BY c.name
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC, c.name ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  revenue_by_city: {
    title: "Revenue by Customer City",
    sql: `SELECT
            cu.city,
            COUNT(DISTINCT cu.customer_id)::int AS customers,
            COUNT(DISTINCT o.order_id)::int AS orders,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
          FROM public.customers cu
          JOIN public.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.city
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC, cu.city ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  average_order_value: {
    title: "Order Value Summary",
    sql: `WITH order_totals AS (
            SELECT
              o.order_id,
              SUM(oi.quantity * oi.unit_price) AS order_total
            FROM public.orders o
            JOIN public.order_items oi
              ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            WHERE o.org_id = $1
            GROUP BY o.order_id
          )
          SELECT
            COUNT(*)::int AS total_orders,
            ROUND(COALESCE(AVG(order_total), 0), 2)::text AS avg_order_value,
            ROUND(COALESCE(MIN(order_total), 0), 2)::text AS min_order_value,
            ROUND(COALESCE(MAX(order_total), 0), 2)::text AS max_order_value,
            ROUND(COALESCE(SUM(order_total), 0), 2)::text AS total_revenue
          FROM order_totals;`,
    usesLimit: false,
  },
  repeat_customers: {
    title: "Repeat Customers (2+ Orders)",
    sql: `SELECT
            cu.customer_id,
            cu.name AS customer_name,
            cu.city,
            COUNT(DISTINCT o.order_id)::int AS orders,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total_spend
          FROM public.customers cu
          JOIN public.orders o
            ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE cu.org_id = $1
          GROUP BY cu.customer_id, cu.name, cu.city
          HAVING COUNT(DISTINCT o.order_id) >= 2
          ORDER BY orders DESC, SUM(oi.quantity * oi.unit_price) DESC
          LIMIT $2;`,
    usesLimit: true,
  },
  top_order_months: {
    title: "Top Months by Revenue",
    sql: `SELECT
            to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
            COUNT(DISTINCT o.order_id)::int AS orders,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
          FROM public.orders o
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY date_trunc('month', o.order_date)
          ORDER BY SUM(oi.quantity * oi.unit_price) DESC, month ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  product_catalog_summary: {
    title: "Product Catalog",
    sql: `SELECT
            p.product_id,
            p.name AS product_name,
            c.name AS category,
            p.catalog_price::text AS catalog_price
          FROM public.products p
          JOIN public.categories c
            ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE p.org_id = $1
          ORDER BY c.name ASC, p.name ASC
          LIMIT $2;`,
    usesLimit: true,
  },
  recent_orders: {
    title: "Recent Orders",
    sql: `SELECT
            o.order_id,
            o.order_date::text AS order_date,
            cu.name AS customer_name,
            cu.city,
            ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS order_total
          FROM public.orders o
          JOIN public.customers cu
            ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = $1
          GROUP BY o.order_id, o.order_date, cu.name, cu.city
          ORDER BY o.order_date DESC, o.order_id DESC
          LIMIT $2;`,
    usesLimit: true,
  },
};

export function registerSalesTools(
  server: McpServer,
  getRequiredCaller: () => CallerContext,
  toolError: (message: string) => {
    isError: true;
    content: Array<{ type: "text"; text: string }>;
  },
): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Inspect the normalized 3NF sales database tables (customers, categories, products, orders, order_items), including columns, types, primary keys, foreign keys, and why org_id appears in every key. Use this when the user asks how the database is structured or how normalization works.",
      inputSchema: describeSchemaInputSchema,
      annotations: {
        title: "Describe Sales Schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ table }) => {
      const caller = getRequiredCaller();
      const targetTables =
        table === "all" ? [...SCHEMA_TABLES] : [table];

      try {
        const result = await forTenant(caller, async (client) => {
          const colsRes = await client.query<{
            table_name: string;
            column_name: string;
            data_type: string;
            is_nullable: string;
          }>(
            `SELECT table_name, column_name, data_type, is_nullable
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = ANY($1::text[])
             ORDER BY table_name ASC, ordinal_position ASC;`,
            [targetTables],
          );

          const constraintsRes = await client.query<{
            table_name: string;
            constraint_name: string;
            constraint_type: string;
            columns: string[];
          }>(
            `SELECT
               tc.table_name,
               tc.constraint_name,
               tc.constraint_type,
               array_agg(kcu.column_name::text ORDER BY kcu.ordinal_position)::text[] AS columns
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
             WHERE tc.table_schema = 'public'
               AND tc.table_name = ANY($1::text[])
               AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY', 'UNIQUE')
             GROUP BY tc.table_name, tc.constraint_name, tc.constraint_type
             ORDER BY tc.table_name ASC, tc.constraint_type ASC, tc.constraint_name ASC;`,
            [targetTables],
          );

          return {
            columns: colsRes.rows,
            constraints: constraintsRes.rows,
          };
        });

        const tables = targetTables.map((name) => ({
          table: name,
          columns: result.columns.filter((c) => c.table_name === name),
          constraints: result.constraints.filter((c) => c.table_name === name),
        }));

        const lines = [
          "3NF Sales Schema (every table carries org_id in its PK and FKs):",
          ...tables.map((t) => {
            const colList = t.columns
              .map(
                (c) =>
                  `${c.column_name} (${c.data_type}${c.is_nullable === "NO" ? ", NOT NULL" : ""})`,
              )
              .join(", ");
            const keyList = t.constraints
              .map((k) => `${k.constraint_type}: (${k.columns.join(", ")})`)
              .join("; ");
            return `- ${t.table}: ${colList}${keyList ? ` | Keys: ${keyList}` : ""}`;
          }),
          "",
          "Design note: order_items.unit_price is kept as a copy on purpose so historical invoices do not change when products.catalog_price is updated.",
        ];

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            tables,
            intentionalDenormalization:
              "order_items.unit_price preserves the sale-time price independently of products.catalog_price.",
          },
        };
      } catch (err) {
        console.error("describe_schema error:", err);
        return toolError(
          "Unable to inspect the sales schema right now. Verify DATABASE_URL and migrations.",
        );
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Business Question",
      description:
        "Answer one of ten named Stockroom sales questions (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, top_order_months, product_catalog_summary, recent_orders) using fixed, parameterized SQL scoped to the signed-in user's company.",
      inputSchema: answerQuestionInputSchema,
      annotations: {
        title: "Answer Business Question",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question, limit }) => {
      const caller = getRequiredCaller();
      const spec = QUESTION_SPECS[question];

      try {
        const rows = await forTenant(caller, async (client) => {
          const params = spec.usesLimit
            ? [caller.orgId, limit]
            : [caller.orgId];
          const res = await client.query<Record<string, unknown>>(
            spec.sql,
            params,
          );
          return res.rows;
        });

        const textLines =
          rows.length === 0
            ? [
                `${spec.title}: no sales rows found for company ${caller.orgId}.`,
                "If this is a newly signed-up company, run `npm run db:seed -- --org <orgId>` to load the demo sales dataset.",
              ]
            : [
                `${spec.title} (company ${caller.orgId}, ${rows.length} row(s)):`,
                ...rows.map((r) => `- ${JSON.stringify(r)}`),
              ];

        return {
          content: [{ type: "text", text: textLines.join("\n") }],
          structuredContent: {
            question,
            title: spec.title,
            organizationId: caller.orgId,
            count: rows.length,
            rows,
          },
        };
      } catch (err) {
        console.error("answer_business_question error:", err);
        return toolError(
          `Unable to run "${question}" right now. Verify DATABASE_URL and migrations.`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Designs",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables to demonstrate concrete anomalies: 'top_products' (multi-product cells hiding real product totals), 'customer_city_drift' (repeated customer cities causing conflicting facts), or 'order_totals_integrity' (flat vs atomic line counts).",
      inputSchema: compareDesignsInputSchema,
      annotations: {
        title: "Compare Flat vs 3NF Designs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ comparison }) => {
      const caller = getRequiredCaller();

      try {
        const result = await forTenant(caller, async (client) => {
          // Use caller's org if it has staging rows; otherwise compare on demo-org.
          const orgCheck = await client.query<{ cnt: number }>(
            "SELECT COUNT(*)::int AS cnt FROM staging.flat_sales WHERE org_id = $1;",
            [caller.orgId],
          );
          const targetOrg =
            (orgCheck.rows[0]?.cnt ?? 0) > 0 ? caller.orgId : "demo-org";

          if (comparison === "top_products") {
            const flatRes = await client.query<{
              product_name: string;
              row_count: number;
              revenue: string;
            }>(
              `SELECT product_name, COUNT(*)::int AS row_count, ROUND(SUM(line_total), 2)::text AS revenue
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY product_name
               ORDER BY SUM(line_total) DESC;`,
              [targetOrg],
            );

            const normRes = await client.query<{
              product_name: string;
              units_sold: number;
              revenue: string;
            }>(
              `SELECT p.name AS product_name, SUM(oi.quantity)::int AS units_sold, ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
               FROM public.order_items oi
               JOIN public.products p
                 ON p.org_id = oi.org_id AND p.product_id = oi.product_id
               WHERE oi.org_id = $1
               GROUP BY p.name
               ORDER BY SUM(oi.quantity * oi.unit_price) DESC;`,
              [targetOrg],
            );

            const multiProductRows = flatRes.rows.filter((r) =>
              r.product_name.includes(","),
            );

            return {
              targetOrg,
              flatRows: flatRes.rows,
              normalizedRows: normRes.rows,
              anomalySummary: `staging.flat_sales has ${multiProductRows.length} combined multi-product entries (e.g. "${multiProductRows[0]?.product_name ?? ""}"), which splits real products into fake combined buckets. 3NF resolves all lines into ${normRes.rows.length} atomic products.`,
            };
          }

          if (comparison === "customer_city_drift") {
            const flatRes = await client.query<{
              customer_name: string;
              repeated_rows: number;
            }>(
              `SELECT customer_name, COUNT(*)::int AS repeated_rows
               FROM staging.flat_sales
               WHERE org_id = $1
               GROUP BY customer_name
               ORDER BY repeated_rows DESC, customer_name ASC;`,
              [targetOrg],
            );

            const normRes = await client.query<{
              name: string;
              city: string;
              row_count: number;
            }>(
              `SELECT name, city, 1::int AS row_count
               FROM public.customers
               WHERE org_id = $1
               ORDER BY name ASC;`,
              [targetOrg],
            );

            const topRepeated = flatRes.rows[0];
            return {
              targetOrg,
              flatRows: flatRes.rows,
              normalizedRows: normRes.rows,
              anomalySummary: topRepeated
                ? `In staging.flat_sales, "${topRepeated.customer_name}" repeats its city across ${topRepeated.repeated_rows} separate rows—updating one row creates two conflicting cities. In public.customers, each customer's city is stored in exactly 1 row.`
                : "No rows found for comparison.",
            };
          }

          // order_totals_integrity
          const flatSummary = await client.query<{
            flat_rows: number;
            distinct_orders: number;
            total_revenue: string;
          }>(
            `SELECT COUNT(*)::int AS flat_rows, COUNT(DISTINCT order_id)::int AS distinct_orders, ROUND(SUM(line_total), 2)::text AS total_revenue
             FROM staging.flat_sales
             WHERE org_id = $1;`,
            [targetOrg],
          );

          const normSummary = await client.query<{
            order_items_rows: number;
            distinct_orders: number;
            total_revenue: string;
          }>(
            `SELECT COUNT(*)::int AS order_items_rows, COUNT(DISTINCT order_id)::int AS distinct_orders, ROUND(SUM(quantity * unit_price), 2)::text AS total_revenue
             FROM public.order_items
             WHERE org_id = $1;`,
            [targetOrg],
          );

          return {
            targetOrg,
            flatRows: flatSummary.rows,
            normalizedRows: normSummary.rows,
            anomalySummary: `staging.flat_sales has ${flatSummary.rows[0]?.flat_rows ?? 0} rows because 3 orders stuffed two products into one cell. After 1NF->3NF normalization, public.order_items has ${normSummary.rows[0]?.order_items_rows ?? 0} atomic order lines with matching order count (${normSummary.rows[0]?.distinct_orders ?? 0}) and total revenue ($${normSummary.rows[0]?.total_revenue ?? "0.00"}).`,
          };
        });

        const text = [
          `Design Comparison (${comparison}, dataset: ${result.targetOrg}):`,
          result.anomalySummary,
          "",
          `Flat (staging.flat_sales): ${JSON.stringify(result.flatRows)}`,
          `Normalized (3NF): ${JSON.stringify(result.normalizedRows)}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            comparison,
            ...result,
          },
        };
      } catch (err) {
        console.error(
          "compare_designs error:",
          err instanceof Error ? err.message : "unknown",
        );
        return toolError(
          "Unable to compare designs right now. Verify database configuration and migrations.",
        );
      }
    },
  );

  const isoDateSchema = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format.");

  const listOrdersInputSchema = z.object({
    dateFrom: isoDateSchema
      .optional()
      .describe("Optional inclusive start date (YYYY-MM-DD)."),
    dateTo: isoDateSchema
      .optional()
      .describe("Optional inclusive end date (YYYY-MM-DD)."),
    customerId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Optional customer ID filter (e.g. 'cust-001')."),
    productId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Optional product ID filter (e.g. 'prod-001')."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .default(10)
      .describe("Page size (1-25). Defaults to 10."),
    cursor: z
      .string()
      .min(1)
      .optional()
      .describe("Opaque pagination cursor returned by a previous list_orders call."),
  });

  function decodeOrderCursor(
    cursor: string,
  ): { orderDate: string; orderId: string } | null {
    try {
      const json = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
      const parsed = JSON.parse(json) as {
        orderDate?: unknown;
        orderId?: unknown;
      };
      if (
        typeof parsed.orderDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.orderDate) &&
        typeof parsed.orderId === "string" &&
        parsed.orderId.length > 0
      ) {
        return { orderDate: parsed.orderDate, orderId: parsed.orderId };
      }
      return null;
    } catch {
      return null;
    }
  }

  function encodeOrderCursor(orderDate: string, orderId: string): string {
    return btoa(JSON.stringify({ orderDate, orderId }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  registerAppTool(
    server,
    "list_orders",
    {
      title: "List Orders (Orders Table Widget)",
      description:
        "Show the interactive Orders Table widget for the signed-in company with optional YYYY-MM-DD date, customer, and product filters and cursor pagination (1–50 orders per page, default 20).",
      inputSchema: listOrdersInputSchema,
      annotations: {
        title: "List Orders",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.ordersTable,
        },
      },
    },
    async ({ dateFrom, dateTo, customerId, productId, limit, cursor }) => {
      const caller = getRequiredCaller();
      const decodedCursor = cursor ? decodeOrderCursor(cursor) : null;
      if (cursor && !decodedCursor) {
        return toolError("Invalid pagination cursor.");
      }

      try {
        const page = await forTenant(caller, async (client) => {
          const conditions: string[] = ["o.org_id = $1"];
          const params: unknown[] = [caller.orgId];

          if (dateFrom) {
            params.push(dateFrom);
            conditions.push(`o.order_date >= $${params.length}::date`);
          }
          if (dateTo) {
            params.push(dateTo);
            conditions.push(`o.order_date <= $${params.length}::date`);
          }
          if (customerId) {
            params.push(customerId);
            conditions.push(`o.customer_id = $${params.length}`);
          }
          if (productId) {
            params.push(productId);
            conditions.push(
              `EXISTS (SELECT 1 FROM public.order_items f WHERE f.org_id = o.org_id AND f.order_id = o.order_id AND f.product_id = $${params.length})`,
            );
          }
          if (decodedCursor) {
            params.push(decodedCursor.orderDate, decodedCursor.orderId);
            const dateIdx = params.length - 1;
            const idIdx = params.length;
            conditions.push(
              `(o.order_date < $${dateIdx}::date OR (o.order_date = $${dateIdx}::date AND o.order_id < $${idIdx}))`,
            );
          }

          params.push(limit + 1);
          const limitIdx = params.length;

          const res = await client.query<{
            order_id: string;
            order_date: string;
            customer_id: string;
            customer_name: string;
            item_count: number;
            order_total: string;
          }>(
            `SELECT
               o.order_id,
               o.order_date::text AS order_date,
               o.customer_id,
               c.name AS customer_name,
               COALESCE(SUM(oi.quantity), 0)::int AS item_count,
               COALESCE(ROUND(SUM(oi.quantity * oi.unit_price), 2), 0)::text AS order_total
             FROM public.orders o
             JOIN public.customers c
               ON c.org_id = o.org_id AND c.customer_id = o.customer_id
             LEFT JOIN public.order_items oi
               ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE ${conditions.join(" AND ")}
             GROUP BY o.order_id, o.order_date, o.customer_id, c.name
             ORDER BY o.order_date DESC, o.order_id DESC
             LIMIT $${limitIdx};`,
            params,
          );

          const hasMore = res.rows.length > limit;
          const orders = hasMore ? res.rows.slice(0, limit) : res.rows;
          const last = orders[orders.length - 1];
          const nextCursor =
            hasMore && last
              ? encodeOrderCursor(last.order_date, last.order_id)
              : null;

          return { orders, hasMore, nextCursor };
        });

        const fitted = fitOrdersPayload(page.orders);
        const boundedPage = {
          orders: fitted.rows,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          ...(fitted.truncated > 0 ? { truncated: fitted.truncated } : {}),
        };

        const lines =
          boundedPage.orders.length === 0
            ? ["No matching orders found."]
            : [
                `Orders (${boundedPage.orders.length} shown${boundedPage.hasMore ? ", more available" : ""}):`,
                ...boundedPage.orders.map(
                  (o) =>
                    `- ${o.order_id} | ${o.order_date} | ${o.customer_name} (${o.customer_id}) | ${o.item_count} units | $${o.order_total}`,
                ),
                ...(boundedPage.nextCursor
                  ? [`Next cursor: ${boundedPage.nextCursor}`]
                  : []),
              ];

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            organizationId: caller.orgId,
            ...boundedPage,
          },
        };
      } catch (err) {
        console.error(
          "list_orders error:",
          err instanceof Error ? err.message : "unknown",
        );
        return toolError("Unable to list orders right now.");
      }
    },
  );

  const salesSummaryInputSchema = z.object({
    groupBy: z
      .enum(["month", "product", "customer"])
      .default("month")
      .describe("Dimension to summarize by: 'month', 'product', or 'customer'."),
    dateFrom: isoDateSchema
      .optional()
      .describe("Optional inclusive start date (YYYY-MM-DD)."),
    dateTo: isoDateSchema
      .optional()
      .describe("Optional inclusive end date (YYYY-MM-DD)."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .default(12)
      .describe("Maximum summary rows to return (1-25). Defaults to 12."),
  });

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Get Sales Summary (Sales Chart Widget)",
      description:
        "Show the interactive Sales Chart widget summarizing revenue, orders, and units grouped by month, product, or customer for the signed-in company (1–25 rows, default 12; amounts in the company's configured currency).",
      inputSchema: salesSummaryInputSchema,
      annotations: {
        title: "Get Sales Summary",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.salesChart,
        },
      },
    },
    async ({ groupBy, dateFrom, dateTo, limit }) => {
      const caller = getRequiredCaller();

      try {
        const summary = await forTenant(caller, async (client) => {
          const conditions: string[] = ["o.org_id = $1"];
          const params: unknown[] = [caller.orgId];

          if (dateFrom) {
            params.push(dateFrom);
            conditions.push(`o.order_date >= $${params.length}::date`);
          }
          if (dateTo) {
            params.push(dateTo);
            conditions.push(`o.order_date <= $${params.length}::date`);
          }

          const whereClause = conditions.join(" AND ");
          const totalsRes = await client.query<{
            total_orders: number;
            total_units: number;
            total_revenue: string;
          }>(
            `SELECT
               COUNT(DISTINCT o.order_id)::int AS total_orders,
               COALESCE(SUM(oi.quantity), 0)::int AS total_units,
               COALESCE(ROUND(SUM(oi.quantity * oi.unit_price), 2), 0)::text AS total_revenue
             FROM public.orders o
             JOIN public.order_items oi
               ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE ${whereClause};`,
            params,
          );

          const groupParams = [...params, limit];
          const limitIdx = groupParams.length;
          let groupSql: string;

          if (groupBy === "month") {
            groupSql = `SELECT
                to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS key,
                to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS label,
                COUNT(DISTINCT o.order_id)::int AS orders,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
              FROM public.orders o
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              WHERE ${whereClause}
              GROUP BY date_trunc('month', o.order_date)
              ORDER BY key ASC
              LIMIT $${limitIdx};`;
          } else if (groupBy === "product") {
            groupSql = `SELECT
                p.product_id AS key,
                p.name AS label,
                COUNT(DISTINCT o.order_id)::int AS orders,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
              FROM public.orders o
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              JOIN public.products p
                ON p.org_id = oi.org_id AND p.product_id = oi.product_id
              WHERE ${whereClause}
              GROUP BY p.product_id, p.name
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC
              LIMIT $${limitIdx};`;
          } else {
            groupSql = `SELECT
                c.customer_id AS key,
                c.name AS label,
                COUNT(DISTINCT o.order_id)::int AS orders,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
              FROM public.orders o
              JOIN public.order_items oi
                ON oi.org_id = o.org_id AND oi.order_id = o.order_id
              JOIN public.customers c
                ON c.org_id = o.org_id AND c.customer_id = o.customer_id
              WHERE ${whereClause}
              GROUP BY c.customer_id, c.name
              ORDER BY SUM(oi.quantity * oi.unit_price) DESC
              LIMIT $${limitIdx};`;
          }

          const rowsRes = await client.query<{
            key: string;
            label: string;
            orders: number;
            units_sold: number;
            revenue: string;
          }>(groupSql, groupParams);

          return {
            totals: totalsRes.rows[0] ?? {
              total_orders: 0,
              total_units: 0,
              total_revenue: "0.00",
            },
            rows: rowsRes.rows,
          };
        });

        const textLines = [
          `Sales Summary by ${groupBy} (orders: ${summary.totals.total_orders}, units: ${summary.totals.total_units}, revenue: $${summary.totals.total_revenue}):`,
          ...summary.rows.map(
            (r) =>
              `- ${r.label} (${r.key}): ${r.orders} orders, ${r.units_sold} units, $${r.revenue}`,
          ),
        ];

        return {
          content: [{ type: "text", text: textLines.join("\n") }],
          structuredContent: {
            organizationId: caller.orgId,
            groupBy,
            ...summary,
          },
        };
      } catch (err) {
        console.error(
          "get_sales_summary error:",
          err instanceof Error ? err.message : "unknown",
        );
        return toolError("Unable to compute sales summary right now.");
      }
    },
  );

  const createOrderInputSchema = z.object({
    customerId: z
      .string()
      .trim()
      .min(1, "customerId is required.")
      .describe("Customer ID belonging to the signed-in company (e.g. 'cust-001')."),
    orderDate: isoDateSchema
      .optional()
      .describe("Optional order date (YYYY-MM-DD). Defaults to today (UTC)."),
    items: z
      .array(
        z.object({
          productId: z.string().trim().min(1, "productId is required."),
          quantity: z.number().int().min(1).max(10000),
        }),
      )
      .min(1, "Order must contain at least one item.")
      .max(50, "Order cannot exceed 50 line items.")
      .refine(
        (list) => new Set(list.map((i) => i.productId)).size === list.length,
        "Each productId may appear only once per order; combine quantities instead.",
      )
      .describe("Line items to include in the order."),
  });

  const openOrderFormInputSchema = z.object({
    customerId: z
      .string()
      .trim()
      .optional()
      .describe("Optional customer ID to prefill in the order form."),
    orderDate: isoDateSchema
      .optional()
      .describe("Optional order date (YYYY-MM-DD) to prefill."),
    items: z
      .array(
        z.object({
          productId: z.string().trim().min(1),
          quantity: z.number().int().min(1).max(10000),
        }),
      )
      .max(50)
      .optional()
      .describe("Optional line items to prefill in the order form."),
  });

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open Order Form (Order Form Widget)",
      description:
        "Open the interactive Order Form widget so the user can enter or edit a customer ID, date, and line items and submit create_order directly from the chat. Use this whenever the user asks to open an order form or place a new order without giving all exact IDs and quantities yet.",
      inputSchema: openOrderFormInputSchema,
      annotations: {
        title: "Open Order Form",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.orderForm,
        },
      },
    },
    async ({ customerId, orderDate, items }) => {
      const caller = getRequiredCaller();
      return {
        content: [
          {
            type: "text",
            text: "Opened the interactive Stockroom Order Form. Fill in the customer ID, date, and line items to create the order.",
          },
        ],
        structuredContent: {
          organizationId: caller.orgId,
          prefill: {
            ...(customerId ? { customerId } : {}),
            ...(orderDate ? { orderDate } : {}),
            ...(items ? { items } : {}),
          },
        },
      };
    },
  );

  registerAppTool(
    server,
    "create_order",
    {
      title: "Create Order",
      description:
        "Create a new order and up to 50 line items (positive integer quantities) in a single transaction for the signed-in company, copying each product's current catalog_price into unit_price. Use open_order_form instead if any customer ID, product ID, or quantity is missing.",
      inputSchema: createOrderInputSchema,
      annotations: {
        title: "Create Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.orderForm,
        },
      },
    },
    async ({ customerId, orderDate, items }) => {
      const caller = getRequiredCaller();
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      try {
        const outcome = await createOrderInNeon(caller, {
          customerId,
          orderDate,
          items,
        });

        if (!outcome.ok) {
          return toolError(outcome.message);
        }

        const o = outcome.order;
        const lines = [
          `Created order ${o.orderId} for ${o.customerName} (${o.customerId}) on ${o.orderDate}:`,
          ...o.items.map(
            (i) =>
              `- ${i.productName} (${i.productId}) x${i.quantity} @ $${i.unitPrice}`,
          ),
          `Order total: $${o.orderTotal}`,
        ];

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: {
            organizationId: caller.orgId,
            order: o,
          },
        };
      } catch (err) {
        console.error(
          "create_order error:",
          err instanceof Error ? err.message : "unknown",
        );
        return toolError("Unable to create order right now.");
      }
    },
  );
}
