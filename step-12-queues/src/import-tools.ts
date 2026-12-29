import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CallerContext } from "./auth";
import { forTenant } from "./db";
import {
  IMPORT_BATCH_SIZE,
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  parseOrdersCsv,
  type OrderImportBatchMessage,
} from "./import-schema";
import { createTenantEnvelope } from "./tenant";
import { enforceWriteRateLimit } from "./user-state";

const FAILED_ROWS_SAMPLE_LIMIT = 20;

const bulkImportOrdersInputSchema = z.object({
  csv: z
    .string()
    .min(1, "CSV text is required.")
    .describe(
      `CSV text with header customer_email,product_name,quantity,order_date. Max ${MAX_CSV_ROWS} rows and ${MAX_CSV_BYTES.toLocaleString("en-US")} bytes.`,
    ),
});

const bulkImportOrdersOutputSchema = z.object({
  importId: z.string(),
  totalRows: z.number().int(),
  batchCount: z.number().int(),
  status: z.literal("processing"),
  message: z.string(),
});

const getImportStatusInputSchema = z.object({
  importId: z
    .string()
    .trim()
    .min(1, "importId is required.")
    .describe("The import ID returned by bulk_import_orders."),
});

const failedRowSampleSchema = z.object({
  rowNumber: z.number().int(),
  reason: z.string(),
});

const getImportStatusOutputSchema = z.object({
  importId: z.string(),
  status: z.enum(["processing", "completed", "completed_with_errors", "refused"]),
  refusalReason: z.string().nullable(),
  totalRows: z.number().int(),
  rowsSucceeded: z.number().int(),
  rowsFailed: z.number().int(),
  rowsPending: z.number().int(),
  finished: z.boolean(),
  failedRowsSample: z.array(failedRowSampleSchema),
  failedRowsTruncated: z.boolean(),
});

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

export function registerImportTools(
  server: McpServer,
  getRequiredCaller: () => CallerContext,
): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk Import Orders",
      description:
        "Queue a CSV of historical orders for background import into Stockroom. Validates the CSV header (customer_email,product_name,quantity,order_date) and size limits, records an import job, enqueues batches of 50 rows, and returns the importId immediately. Poll get_import_status to track progress and failed rows.",
      inputSchema: bulkImportOrdersInputSchema,
      outputSchema: bulkImportOrdersOutputSchema,
      annotations: {
        title: "Bulk Import Orders",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ csv }) => {
      const caller = getRequiredCaller();
      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can bulk import orders. Ask a company admin if you need access.",
        );
      }
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      const parsed = parseOrdersCsv(csv);
      if (!parsed.ok) {
        return toolError(parsed.error);
      }

      const rows = parsed.rows;
      const importId = `imp-${crypto.randomUUID().slice(0, 12)}`;

      try {
        await forTenant(caller, async (client) => {
          await client.query(
            `INSERT INTO public.imports (org_id, import_id, created_by, status, total_rows)
             VALUES ($1, $2, $3, 'processing', $4);`,
            [caller.orgId, importId, caller.userId, rows.length],
          );
        });

        const batches: OrderImportBatchMessage[] = [];
        for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
          batches.push({
            importId,
            tenant: createTenantEnvelope(caller),
            rows: rows.slice(i, i + IMPORT_BATCH_SIZE),
          });
        }

        const queueMessages = batches.map((body) => ({ body }));
        for (let i = 0; i < queueMessages.length; i += 100) {
          await env.ORDER_IMPORTS_QUEUE.sendBatch(queueMessages.slice(i, i + 100));
        }

        const structuredContent = {
          importId,
          totalRows: rows.length,
          batchCount: batches.length,
          status: "processing" as const,
          message: `Queued ${rows.length} order row(s) in ${batches.length} batch(es). Call get_import_status with importId "${importId}" to track completion and any failed rows.`,
        };

        return {
          structuredContent,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(structuredContent, null, 2),
            },
          ],
        };
      } catch (err) {
        console.error("bulk_import_orders failed:", err);
        return toolError(
          "Unable to queue order import right now. Check the database connection and try again.",
        );
      }
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get Import Status",
      description:
        "Check the status of one of your background order imports by importId. Returns row counts (total, succeeded, failed, pending), whether the import has finished, and a bounded sample of failed row reasons.",
      inputSchema: getImportStatusInputSchema,
      outputSchema: getImportStatusOutputSchema,
      annotations: {
        title: "Get Import Status",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      const caller = getRequiredCaller();

      try {
        const statusResult = await forTenant(caller, async (client) => {
          const importRes = await client.query<{
            import_id: string;
            status: "processing" | "completed" | "completed_with_errors" | "refused";
            refusal_reason: string | null;
            total_rows: number;
          }>(
            `SELECT import_id, status, refusal_reason, total_rows
             FROM public.imports
             WHERE org_id = $1 AND import_id = $2 AND created_by = $3
             LIMIT 1;`,
            [caller.orgId, importId, caller.userId],
          );

          if (importRes.rows.length === 0) {
            return null;
          }

          const imp = importRes.rows[0];
          const countsRes = await client.query<{
            succeeded_count: string;
            failed_count: string;
          }>(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'succeeded')::text AS succeeded_count,
               COUNT(*) FILTER (WHERE status = 'failed')::text AS failed_count
             FROM public.import_rows
             WHERE org_id = $1 AND import_id = $2;`,
            [caller.orgId, importId],
          );

          const rowsSucceeded = Number(countsRes.rows[0]?.succeeded_count ?? "0");
          const rowsFailed = Number(countsRes.rows[0]?.failed_count ?? "0");
          const rowsPending = Math.max(
            0,
            imp.total_rows - rowsSucceeded - rowsFailed,
          );
          const finished =
            imp.status === "refused" || rowsSucceeded + rowsFailed >= imp.total_rows;

          let effectiveStatus = imp.status;
          if (finished && imp.status === "processing") {
            effectiveStatus = rowsFailed > 0 ? "completed_with_errors" : "completed";
          }

          const failedRes = await client.query<{
            row_number: number;
            error_reason: string | null;
          }>(
            `SELECT row_number, error_reason
             FROM public.import_rows
             WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
             ORDER BY row_number ASC
             LIMIT $3;`,
            [caller.orgId, importId, FAILED_ROWS_SAMPLE_LIMIT],
          );

          return {
            importId: imp.import_id,
            status: effectiveStatus,
            refusalReason: imp.refusal_reason,
            totalRows: imp.total_rows,
            rowsSucceeded,
            rowsFailed,
            rowsPending,
            finished,
            failedRowsSample: failedRes.rows.map((r) => ({
              rowNumber: r.row_number,
              reason: r.error_reason ?? "Unknown error",
            })),
            failedRowsTruncated: rowsFailed > FAILED_ROWS_SAMPLE_LIMIT,
          };
        });

        if (!statusResult) {
          return toolError(
            `Import "${importId}" was not found for your account in this company.`,
          );
        }

        return {
          structuredContent: statusResult,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(statusResult, null, 2),
            },
          ],
        };
      } catch (err) {
        console.error("get_import_status failed:", err);
        return toolError(
          "Unable to read import status right now. Please try again.",
        );
      }
    },
  );
}
