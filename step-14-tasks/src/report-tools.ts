import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import {
  SALES_REPORT_APPROVAL_EVENT,
  type SalesReportSummary,
} from "./sales-report-workflow";
import {
  generateSalesReportInputSchema,
  startSalesReportTask,
} from "./tasks";
import { createTenantEnvelope, type TenantContext } from "./tenant";
import { WIDGET_URIS } from "./widgets";

const generateSalesReportOutputSchema = z.object({
  taskId: z.string(),
  status: z.string(),
  statusMessage: z.string().optional(),
  pollInterval: z.number().int().optional(),
  progressPercent: z.number().int().optional(),
  currentStep: z.string().optional(),
});

const startSalesReportInputSchema = z.object({
  year: z
    .number()
    .int()
    .min(2000, "Year must be 2000 or later.")
    .max(2100, "Year must be 2100 or earlier.")
    .describe("Four-digit calendar year for the sales report (e.g., 2026)."),
});

const startSalesReportOutputSchema = z.object({
  runId: z.string(),
  year: z.number().int(),
  status: z.string(),
  message: z.string(),
});

const getReportStatusInputSchema = z.object({
  runId: z
    .string()
    .trim()
    .min(1, "runId is required.")
    .max(128, "runId is too long.")
    .describe("The Workflow run ID returned by start_sales_report."),
});

const getReportStatusOutputSchema = z.object({
  runId: z.string(),
  year: z.number().int(),
  status: z.string(),
  currentStep: z.string(),
  progressPercent: z.number().int(),
  statusMessage: z.string().nullable(),
  totalOrders: z.number().int(),
  totalRevenueCents: z.number(),
  summary: z.unknown().nullable(),
  elicitation: z.unknown().nullable(),
  refusalReason: z.string().nullable(),
  errorMessage: z.string().nullable(),
});

const approveReportInputSchema = z.object({
  runId: z
    .string()
    .trim()
    .min(1, "runId is required.")
    .max(128, "runId is too long.")
    .describe("The Workflow run ID waiting for manager approval."),
  note: z
    .string()
    .trim()
    .max(500, "Approval note cannot exceed 500 characters.")
    .optional()
    .describe("Optional short approval note."),
});

const approveReportOutputSchema = z.object({
  runId: z.string(),
  accepted: z.boolean(),
  status: z.string(),
  message: z.string(),
});

interface ReportRow {
  report_id: string;
  year: number;
  status: string;
  current_step: string;
  progress_percent: number;
  status_message: string | null;
  total_orders: number;
  total_revenue_cents: string;
  summary_json: SalesReportSummary | null;
  elicitation_json: unknown | null;
  refusal_reason: string | null;
  error_message: string | null;
}

type ToolErrorFn = (message: string) => {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
};

export function registerReportTools(
  server: McpServer,
  getRequiredTenant: () => TenantContext,
  toolError: ToolErrorFn,
): void {
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate Sales Report (Task)",
      description:
        "Start a durable sales report as an MCP Task backed by a Cloudflare Workflow. Returns a taskId handle immediately; clients with Tasks support poll tasks/get and fetch tasks/result, and TaskStatus widget displays live progress and the finished report.",
      inputSchema: generateSalesReportInputSchema,
      outputSchema: generateSalesReportOutputSchema,
      annotations: {
        title: "Generate Sales Report (Task)",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.taskStatus,
        },
      },
    },
    async (input) => {
      const caller = getRequiredTenant();
      try {
        const task = await startSalesReportTask(caller, env, input);
        return {
          content: [
            {
              type: "text",
              text: `Started sales report task ${task.taskId} (status: ${task.status}).`,
            },
          ],
          structuredContent: {
            taskId: task.taskId,
            status: task.status,
            statusMessage: task.statusMessage,
            pollInterval: task.pollInterval,
            progressPercent: task.progressPercent,
            currentStep: task.currentStep,
          },
          _meta: {
            ui: {
              resourceUri: WIDGET_URIS.taskStatus,
            },
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        return toolError(`Unable to start sales report task: ${msg}`);
      }
    },
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start Sales Report",
      description:
        "Start a durable year-end sales report Workflow for your active company. Returns a runId immediately; use get_report_status to track progress and approve_report (admin only) to publish.",
      inputSchema: startSalesReportInputSchema,
      outputSchema: startSalesReportOutputSchema,
      annotations: {
        title: "Start Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ year }) => {
      const caller = getRequiredTenant();
      const envelope = createTenantEnvelope(caller);
      const reportId = `rpt-${crypto.randomUUID().slice(0, 12)}`;

      try {
        await forTenant(caller, async (client) => {
          await client.query(
            `INSERT INTO public.sales_reports (
               org_id, report_id, started_by, year, status, current_step
             )
             VALUES ($1, $2, $3, $4, 'running', 'queued')
             ON CONFLICT (org_id, report_id) DO NOTHING;`,
            [caller.orgId, reportId, caller.userId, year],
          );
        });

        await env.SALES_REPORT_WORKFLOW.create({
          id: reportId,
          params: {
            envelope,
            year,
            reportId,
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        return toolError(`Unable to start sales report Workflow: ${msg}`);
      }

      return {
        content: [
          {
            type: "text",
            text: `Started ${year} sales report Workflow. Run ID: ${reportId}. Use get_report_status to check progress.`,
          },
        ],
        structuredContent: {
          runId: reportId,
          year,
          status: "running",
          message: `Started ${year} sales report Workflow.`,
        },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Report Status",
      description:
        "Check the current step, status, and summary of a sales report Workflow run belonging to your active company.",
      inputSchema: getReportStatusInputSchema,
      outputSchema: getReportStatusOutputSchema,
      annotations: {
        title: "Get Report Status",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      const caller = getRequiredTenant();

      let row: ReportRow | undefined;
      try {
        row = await forTenant(caller, async (client) => {
          const res = await client.query<ReportRow>(
            `SELECT
               report_id,
               year,
               status,
               current_step,
               progress_percent,
               status_message,
               total_orders,
               total_revenue_cents::text AS total_revenue_cents,
               summary_json,
               elicitation_json,
               refusal_reason,
               error_message
             FROM public.sales_reports
             WHERE org_id = $1 AND report_id = $2
             LIMIT 1;`,
            [caller.orgId, runId],
          );
          return res.rows[0];
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        return toolError(`Unable to read report status: ${msg}`);
      }

      if (!row) {
        return toolError(
          `Report run "${runId}" was not found for your company.`,
        );
      }

      const revenueDollars = (Number(row.total_revenue_cents) / 100).toFixed(2);
      const lines = [
        `Report ${row.report_id} (${row.year}): status=${row.status}, step=${row.current_step}`,
        `Orders: ${row.total_orders}, Revenue: $${revenueDollars}`,
      ];
      if (row.refusal_reason) {
        lines.push(`Refusal reason: ${row.refusal_reason}`);
      }
      if (row.error_message) {
        lines.push(`Error: ${row.error_message}`);
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          runId: row.report_id,
          year: row.year,
          status: row.status,
          currentStep: row.current_step,
          progressPercent: row.progress_percent ?? 0,
          statusMessage: row.status_message,
          totalOrders: row.total_orders,
          totalRevenueCents: Number(row.total_revenue_cents),
          summary: row.summary_json,
          elicitation: row.elicitation_json,
          refusalReason: row.refusal_reason,
          errorMessage: row.error_message,
        },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve Sales Report",
      description:
        "Admin-only tool to approve a waiting sales report Workflow run so it can proceed to publish. Re-checks membership and admin role right before publishing.",
      inputSchema: approveReportInputSchema,
      outputSchema: approveReportOutputSchema,
      annotations: {
        title: "Approve Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId, note }) => {
      const caller = getRequiredTenant();
      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can approve sales reports.",
        );
      }

      let row: Pick<ReportRow, "report_id" | "status"> | undefined;
      try {
        row = await forTenant(caller, async (client) => {
          const res = await client.query<Pick<ReportRow, "report_id" | "status">>(
            `SELECT report_id, status
             FROM public.sales_reports
             WHERE org_id = $1 AND report_id = $2
             LIMIT 1;`,
            [caller.orgId, runId],
          );
          return res.rows[0];
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        return toolError(`Unable to look up report run: ${msg}`);
      }

      if (!row) {
        return toolError(
          `Report run "${runId}" was not found for your company.`,
        );
      }

      if (row.status !== "waiting_approval") {
        return toolError(
          `Report run "${runId}" is currently "${row.status}" and cannot be approved.`,
        );
      }

      try {
        const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
        await instance.sendEvent({
          type: SALES_REPORT_APPROVAL_EVENT,
          payload: {
            approverUserId: caller.userId,
            approverOrgId: caller.orgId,
            note: note ?? null,
            approvedAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        return toolError(`Unable to send approval event: ${msg}`);
      }

      return {
        content: [
          {
            type: "text",
            text: `Approval sent for report ${runId}. Use get_report_status to confirm it published.`,
          },
        ],
        structuredContent: {
          runId,
          accepted: true,
          status: "approval_sent",
          message: `Approval sent for report ${runId}.`,
        },
      };
    },
  );
}
