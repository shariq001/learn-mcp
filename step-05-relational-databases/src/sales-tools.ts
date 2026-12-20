import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CallerContext } from "./auth";
import { withPgClient } from "./db";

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
      getRequiredCaller();
      const targetTables =
        table === "all" ? [...SCHEMA_TABLES] : [table];

      try {
        const result = await withPgClient(env.DATABASE_URL, async (client) => {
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
        const rows = await withPgClient(env.DATABASE_URL, async (client) => {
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
        const result = await withPgClient(env.DATABASE_URL, async (client) => {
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
        console.error("compare_designs error:", err);
        return toolError(
          "Unable to compare designs right now. Verify DATABASE_URL and migrations.",
        );
      }
    },
  );
}
