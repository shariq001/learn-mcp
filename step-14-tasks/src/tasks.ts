import { z } from "zod";
import { forTenant } from "./db";
import {
  LARGE_REPORT_CONFIRM_EVENT,
  type LargeReportElicitation,
  type SalesReportSummary,
  verifyStarterMembership,
} from "./sales-report-workflow";
import { createTenantEnvelope, type TenantContext } from "./tenant";

export const TASK_TTL_MS = 24 * 60 * 60 * 1000;
export const TASK_POLL_INTERVAL_MS = 2000;

export type McpTaskStatus =
  | "working"
  | "input_required"
  | "completed"
  | "failed"
  | "cancelled";

export interface McpTaskObject {
  taskId: string;
  status: McpTaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttl: number;
  pollInterval?: number;
  progressPercent?: number;
  currentStep?: string;
  elicitation?: LargeReportElicitation | null;
}

export const generateSalesReportInputSchema = z
  .object({
    year: z
      .number()
      .int()
      .min(2000, "Year must be 2000 or later.")
      .max(2100, "Year must be 2100 or earlier.")
      .optional()
      .describe("Four-digit calendar year for a 1-year sales report (e.g., 2026)."),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "startDate must be YYYY-MM-DD.")
      .optional()
      .describe("Optional inclusive start date (YYYY-MM-DD) for custom or multi-year reports."),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "endDate must be YYYY-MM-DD.")
      .optional()
      .describe("Optional exclusive end date (YYYY-MM-DD) for custom or multi-year reports."),
  })
  .refine(
    (v) =>
      v.year !== undefined ||
      (v.startDate !== undefined && v.endDate !== undefined),
    {
      message: "Provide either year, or both startDate and endDate.",
    },
  )
  .refine(
    (v) => {
      if (v.startDate && v.endDate) {
        return Date.parse(v.endDate) > Date.parse(v.startDate);
      }
      return true;
    },
    {
      message: "endDate must be after startDate.",
    },
  );

export type GenerateSalesReportInput = z.infer<
  typeof generateSalesReportInputSchema
>;

export interface TaskReportRow {
  org_id: string;
  report_id: string;
  started_by: string;
  year: number;
  start_date: string | null;
  end_date: string | null;
  status: string;
  current_step: string;
  progress_percent: number;
  status_message: string | null;
  total_orders: number;
  total_revenue_cents: string;
  summary_json: SalesReportSummary | null;
  elicitation_json: LargeReportElicitation | null;
  refusal_reason: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export function resolveReportRange(input: GenerateSalesReportInput): {
  year: number;
  startDate: string;
  endDate: string;
} {
  if (input.startDate && input.endDate) {
    const parsedYear = Number(input.startDate.slice(0, 4));
    return {
      year: Number.isFinite(parsedYear) ? parsedYear : new Date().getUTCFullYear(),
      startDate: input.startDate,
      endDate: input.endDate,
    };
  }
  const year = input.year ?? new Date().getUTCFullYear();
  return {
    year,
    startDate: `${year}-01-01`,
    endDate: `${year + 1}-01-01`,
  };
}

export function mapDbStatusToMcp(
  dbStatus: string,
  workflowStatus?: string,
): McpTaskStatus {
  if (workflowStatus === "terminated") return "cancelled";
  if (workflowStatus === "errored") return "failed";

  switch (dbStatus) {
    case "completed":
    case "published":
      return "completed";
    case "input_required":
    case "waiting_approval":
      return "input_required";
    case "cancelled":
    case "refused":
      return "cancelled";
    case "failed":
      return "failed";
    default:
      return "working";
  }
}

function toIso(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

export function rowToMcpTask(
  row: TaskReportRow,
  workflowStatus?: string,
): McpTaskObject {
  const status = mapDbStatusToMcp(row.status, workflowStatus);
  const task: McpTaskObject = {
    taskId: row.report_id,
    status,
    statusMessage:
      row.status_message ??
      row.refusal_reason ??
      row.error_message ??
      `Step: ${row.current_step}`,
    createdAt: toIso(row.created_at),
    lastUpdatedAt: toIso(row.updated_at),
    ttl: TASK_TTL_MS,
    progressPercent: row.progress_percent ?? 0,
    currentStep: row.current_step,
  };

  if (status === "working" || status === "input_required") {
    task.pollInterval = TASK_POLL_INTERVAL_MS;
  }

  if (status === "input_required" && row.elicitation_json) {
    task.elicitation = row.elicitation_json;
  }

  return task;
}

async function fetchTenantTaskRow(
  caller: TenantContext,
  taskId: string,
): Promise<TaskReportRow | null> {
  return forTenant(caller, async (client) => {
    const res = await client.query<TaskReportRow>(
      `SELECT
         org_id,
         report_id,
         started_by,
         year,
         start_date::text AS start_date,
         end_date::text AS end_date,
         status,
         current_step,
         progress_percent,
         status_message,
         total_orders,
         total_revenue_cents::text AS total_revenue_cents,
         summary_json,
         elicitation_json,
         refusal_reason,
         error_message,
         created_at::text AS created_at,
         updated_at::text AS updated_at
       FROM public.sales_reports
       WHERE org_id = $1 AND report_id = $2
       LIMIT 1;`,
      [caller.orgId, taskId],
    );
    return res.rows[0] ?? null;
  });
}

async function readWorkflowStatusSafe(
  env: Env,
  taskId: string,
): Promise<string | undefined> {
  try {
    const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
    const info = await instance.status();
    return info.status;
  } catch {
    return undefined;
  }
}

export async function startSalesReportTask(
  caller: TenantContext,
  env: Env,
  input: GenerateSalesReportInput,
): Promise<McpTaskObject> {
  const { year, startDate, endDate } = resolveReportRange(input);
  const envelope = createTenantEnvelope(caller);
  const reportId = `rpt-${crypto.randomUUID().slice(0, 12)}`;
  const nowIso = new Date().toISOString();

  await forTenant(caller, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (
         org_id, report_id, started_by, year, start_date, end_date,
         status, current_step, progress_percent, status_message, is_task
       )
       VALUES ($1, $2, $3, $4, $5::date, $6::date, 'running', 'queued', 0, $7, true)
       ON CONFLICT (org_id, report_id) DO NOTHING;`,
      [
        caller.orgId,
        reportId,
        caller.userId,
        year,
        startDate,
        endDate,
        `Queued ${startDate} to ${endDate} sales report.`,
      ],
    );
  });

  await env.SALES_REPORT_WORKFLOW.create({
    id: reportId,
    params: {
      envelope,
      year,
      startDate,
      endDate,
      reportId,
      mode: "task",
    },
  });

  return {
    taskId: reportId,
    status: "working",
    statusMessage: `Queued ${startDate} to ${endDate} sales report.`,
    createdAt: nowIso,
    lastUpdatedAt: nowIso,
    ttl: TASK_TTL_MS,
    pollInterval: TASK_POLL_INTERVAL_MS,
    progressPercent: 0,
    currentStep: "queued",
  };
}

export async function getTaskById(
  caller: TenantContext,
  env: Env,
  taskId: string,
): Promise<McpTaskObject | null> {
  const row = await fetchTenantTaskRow(caller, taskId);
  if (!row) return null;

  const wfStatus = await readWorkflowStatusSafe(env, taskId);
  return rowToMcpTask(row, wfStatus);
}

export async function cancelTaskById(
  caller: TenantContext,
  env: Env,
  taskId: string,
  reason = "Cancelled by caller.",
): Promise<McpTaskObject | null> {
  const row = await fetchTenantTaskRow(caller, taskId);
  if (!row) return null;

  try {
    const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
    await instance.terminate();
  } catch {
    // Instance may already be completed or terminated.
  }

  const updated = await forTenant(caller, async (client) => {
    const res = await client.query<TaskReportRow>(
      `UPDATE public.sales_reports
       SET status = 'cancelled',
           current_step = 'cancelled',
           refusal_reason = $3,
           status_message = $3,
           elicitation_json = NULL,
           updated_at = now()
       WHERE org_id = $1 AND report_id = $2
       RETURNING
         org_id,
         report_id,
         started_by,
         year,
         start_date::text AS start_date,
         end_date::text AS end_date,
         status,
         current_step,
         progress_percent,
         status_message,
         total_orders,
         total_revenue_cents::text AS total_revenue_cents,
         summary_json,
         elicitation_json,
         refusal_reason,
         error_message,
         created_at::text AS created_at,
         updated_at::text AS updated_at;`,
      [caller.orgId, taskId, reason],
    );
    return res.rows[0];
  });

  return updated ? rowToMcpTask(updated, "terminated") : null;
}

export async function getTaskResultById(
  caller: TenantContext,
  taskId: string,
): Promise<
  | { found: false }
  | { found: true; ready: false; status: McpTaskStatus; reason: string }
  | {
      found: true;
      ready: true;
      result: {
        content: Array<{ type: "text"; text: string }>;
        structuredContent: Record<string, unknown>;
        _meta: Record<string, unknown>;
      };
    }
> {
  const row = await fetchTenantTaskRow(caller, taskId);
  if (!row) return { found: false };

  const status = mapDbStatusToMcp(row.status);
  if (status !== "completed") {
    return {
      found: true,
      ready: false,
      status,
      reason:
        row.refusal_reason ??
        row.error_message ??
        row.status_message ??
        `Task is currently ${status}.`,
    };
  }

  const revenueDollars = (Number(row.total_revenue_cents) / 100).toFixed(2);
  return {
    found: true,
    ready: true,
    result: {
      content: [
        {
          type: "text",
          text: `Sales report ${row.report_id} (${row.start_date ?? row.year} to ${row.end_date ?? row.year + 1}) completed: ${row.total_orders} orders, $${revenueDollars} total revenue.`,
        },
      ],
      structuredContent: {
        taskId: row.report_id,
        year: row.year,
        startDate: row.start_date,
        endDate: row.end_date,
        status: "completed",
        totalOrders: row.total_orders,
        totalRevenueCents: Number(row.total_revenue_cents),
        summary: row.summary_json,
      },
      _meta: {
        "io.modelcontextprotocol/related-task": {
          taskId: row.report_id,
        },
      },
    },
  };
}

export async function listTenantTasks(
  caller: TenantContext,
  limit = 20,
): Promise<McpTaskObject[]> {
  const rows = await forTenant(caller, async (client) => {
    const res = await client.query<TaskReportRow>(
      `SELECT
         org_id,
         report_id,
         started_by,
         year,
         start_date::text AS start_date,
         end_date::text AS end_date,
         status,
         current_step,
         progress_percent,
         status_message,
         total_orders,
         total_revenue_cents::text AS total_revenue_cents,
         summary_json,
         elicitation_json,
         refusal_reason,
         error_message,
         created_at::text AS created_at,
         updated_at::text AS updated_at
       FROM public.sales_reports
       WHERE org_id = $1
       ORDER BY created_at DESC
       LIMIT $2;`,
      [caller.orgId, limit],
    );
    return res.rows;
  });

  return rows.map((row) => rowToMcpTask(row));
}

export async function updateTaskInput(
  caller: TenantContext,
  env: Env,
  taskId: string,
  action: "accept" | "decline" | "cancel",
  content?: { confirm?: boolean },
): Promise<
  | { ok: false; code: number; message: string }
  | { ok: true; task: McpTaskObject }
> {
  const row = await fetchTenantTaskRow(caller, taskId);
  if (!row) {
    return { ok: false, code: -32602, message: "Task not found." };
  }

  if (row.started_by !== caller.userId) {
    return {
      ok: false,
      code: -32001,
      message:
        "Forbidden: only the user who started this task can respond to its input prompt.",
    };
  }

  if (mapDbStatusToMcp(row.status) !== "input_required") {
    return {
      ok: false,
      code: -32602,
      message: `Task "${taskId}" is not waiting for input (current status: ${row.status}).`,
    };
  }

  // Re-check live membership in D1 right when the answer arrives.
  const membership = await verifyStarterMembership(
    env.DB,
    caller.orgId,
    caller.userId,
  );
  if (!membership.allowed) {
    const cancelled = await cancelTaskById(
      caller,
      env,
      taskId,
      membership.reason ??
        "Task cancelled: user is no longer a member of this company.",
    );
    return {
      ok: true,
      task:
        cancelled ??
        rowToMcpTask({
          ...row,
          status: "cancelled",
          refusal_reason:
            membership.reason ??
            "Task cancelled: user is no longer a member of this company.",
        }),
    };
  }

  const confirmed = action === "accept" && content?.confirm !== false;

  try {
    const instance = await env.SALES_REPORT_WORKFLOW.get(taskId);
    await instance.sendEvent({
      type: LARGE_REPORT_CONFIRM_EVENT,
      payload: {
        responderUserId: caller.userId,
        responderOrgId: caller.orgId,
        confirm: confirmed,
        respondedAt: new Date().toISOString(),
      },
    });
  } catch {
    if (!confirmed) {
      const cancelled = await cancelTaskById(
        caller,
        env,
        taskId,
        "Cancelled by user at confirmation prompt.",
      );
      if (cancelled) return { ok: true, task: cancelled };
    }
    return {
      ok: false,
      code: -32603,
      message: `Unable to deliver task input to Workflow "${taskId}".`,
    };
  }

  if (!confirmed) {
    const cancelled = await cancelTaskById(
      caller,
      env,
      taskId,
      "Cancelled by user at confirmation prompt.",
    );
    if (cancelled) return { ok: true, task: cancelled };
  }

  const refreshed = await getTaskById(caller, env, taskId);
  return {
    ok: true,
    task:
      refreshed ??
      rowToMcpTask({
        ...row,
        status: "running",
        status_message: "Confirmation received; resuming report...",
      }),
  };
}

export interface JsonRpcRequestLike {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function jsonRpcOk(id: string | number | null | undefined, result: unknown): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  });
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });
}

/**
 * Intercepts MCP Tasks extension JSON-RPC methods (`tasks/get`, `tasks/result`,
 * `tasks/cancel`, `tasks/list`, `tasks/update`, and task-augmented `tools/call`
 * for `generate_sales_report`) on `/mcp`. Returns null if the request should
 * continue to the standard `createMcpHandler`.
 */
export async function maybeHandleTaskRpc(
  rpc: JsonRpcRequestLike,
  caller: TenantContext,
  env: Env,
): Promise<Response | null> {
  const method = rpc.method;
  const params = (rpc.params ?? {}) as Record<string, unknown>;

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const hasTaskParam =
      params.task !== undefined &&
      params.task !== null &&
      typeof params.task === "object";

    if (toolName === "generate_sales_report" && hasTaskParam) {
      const parsed = generateSalesReportInputSchema.safeParse(
        params.arguments ?? {},
      );
      if (!parsed.success) {
        return jsonRpcError(
          rpc.id,
          -32602,
          parsed.error.issues.map((i) => i.message).join("; "),
        );
      }
      const task = await startSalesReportTask(caller, env, parsed.data);
      return jsonRpcOk(rpc.id, { task });
    }
    return null;
  }

  if (method === "tasks/get") {
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!taskId) {
      return jsonRpcError(rpc.id, -32602, "taskId is required.");
    }
    const task = await getTaskById(caller, env, taskId);
    if (!task) {
      return jsonRpcError(rpc.id, -32602, "Task not found.");
    }
    return jsonRpcOk(rpc.id, task);
  }

  if (method === "tasks/result") {
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!taskId) {
      return jsonRpcError(rpc.id, -32602, "taskId is required.");
    }
    const outcome = await getTaskResultById(caller, taskId);
    if (!outcome.found) {
      return jsonRpcError(rpc.id, -32602, "Task not found.");
    }
    if (!outcome.ready) {
      return jsonRpcError(
        rpc.id,
        -32602,
        `Task "${taskId}" is not completed (${outcome.status}): ${outcome.reason}`,
      );
    }
    return jsonRpcOk(rpc.id, outcome.result);
  }

  if (method === "tasks/cancel") {
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    if (!taskId) {
      return jsonRpcError(rpc.id, -32602, "taskId is required.");
    }
    const task = await cancelTaskById(caller, env, taskId);
    if (!task) {
      return jsonRpcError(rpc.id, -32602, "Task not found.");
    }
    return jsonRpcOk(rpc.id, task);
  }

  if (method === "tasks/list") {
    const tasks = await listTenantTasks(caller);
    return jsonRpcOk(rpc.id, { tasks });
  }

  if (method === "tasks/update") {
    const taskId = typeof params.taskId === "string" ? params.taskId.trim() : "";
    const action = params.action;
    if (
      !taskId ||
      (action !== "accept" && action !== "decline" && action !== "cancel")
    ) {
      return jsonRpcError(
        rpc.id,
        -32602,
        "taskId and action ('accept' | 'decline' | 'cancel') are required.",
      );
    }
    const content =
      params.content && typeof params.content === "object"
        ? (params.content as { confirm?: boolean })
        : undefined;
    const outcome = await updateTaskInput(caller, env, taskId, action, content);
    if (!outcome.ok) {
      return jsonRpcError(rpc.id, outcome.code, outcome.message);
    }
    return jsonRpcOk(rpc.id, outcome.task);
  }

  return null;
}
