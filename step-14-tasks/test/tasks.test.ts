/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as dbModule from "../src/db";
import {
  LARGE_REPORT_MAX_DAYS,
  verifyStarterMembership,
} from "../src/sales-report-workflow";
import {
  maybeHandleTaskRpc,
  resolveReportRange,
  type TaskReportRow,
} from "../src/tasks";
import type { TenantContext } from "../src/tenant";

interface EnvWithTestMigrations extends Env {
  TEST_MIGRATIONS: D1Migration[];
}

async function seedOrgMember(
  db: D1Database,
  orgId: string,
  userId: string,
  email: string,
  role: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO organization (id, name, slug, createdAt)
       VALUES (?, ?, ?, ?)`,
    )
    .bind(orgId, `Org ${orgId}`, orgId, now)
    .run();

  await db
    .prepare(
      `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 1, ?, ?)`,
    )
    .bind(userId, `User ${userId}`, email, now, now)
    .run();

  await db
    .prepare(
      `INSERT OR REPLACE INTO member (id, organizationId, userId, role, createdAt)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(`${orgId}:${userId}`, orgId, userId, role, now)
    .run();
}

describe("Step 14: Long-Running Work with MCP Tasks", () => {
  const store = new Map<string, TaskReportRow>();
  const terminatedIds: string[] = [];
  const sentEvents: Array<{ id: string; type: string; payload: unknown }> = [];

  beforeAll(async () => {
    const testEnv = env as EnvWithTestMigrations;
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  beforeEach(() => {
    store.clear();
    terminatedIds.length = 0;
    sentEvents.length = 0;
    vi.restoreAllMocks();

    vi.spyOn(dbModule, "forTenant").mockImplementation(
      async (tenant, fn) => {
        const fakeClient = {
          query: async (sql: string, params: unknown[] = []) => {
            const normalized = sql.replace(/\s+/g, " ").trim().toUpperCase();
            if (normalized.startsWith("INSERT INTO PUBLIC.SALES_REPORTS")) {
              const [
                orgId,
                reportId,
                startedBy,
                year,
                startDate,
                endDate,
                statusMessage,
              ] = params as [
                string,
                string,
                string,
                number,
                string,
                string,
                string,
              ];
              const key = `${orgId}:${reportId}`;
              const now = new Date().toISOString();
              if (!store.has(key)) {
                store.set(key, {
                  org_id: orgId,
                  report_id: reportId,
                  started_by: startedBy,
                  year,
                  start_date: startDate,
                  end_date: endDate,
                  status: "running",
                  current_step: "queued",
                  progress_percent: 0,
                  status_message: statusMessage,
                  total_orders: 0,
                  total_revenue_cents: "0",
                  summary_json: null,
                  elicitation_json: null,
                  refusal_reason: null,
                  error_message: null,
                  created_at: now,
                  updated_at: now,
                });
              }
              return { rows: [] };
            }

            if (normalized.startsWith("SELECT") && normalized.includes("FROM PUBLIC.SALES_REPORTS")) {
              if (normalized.includes("AND REPORT_ID = $2")) {
                const [orgId, reportId] = params as [string, string];
                if (orgId !== tenant.orgId) return { rows: [] };
                const row = store.get(`${orgId}:${reportId}`);
                return { rows: row ? [row] : [] };
              }
              const [orgId] = params as [string];
              const rows = Array.from(store.values()).filter(
                (r) => r.org_id === orgId,
              );
              return { rows };
            }

            if (normalized.startsWith("UPDATE PUBLIC.SALES_REPORTS")) {
              const [orgId, reportId, reason] = params as [
                string,
                string,
                string,
              ];
              const key = `${orgId}:${reportId}`;
              const existing = store.get(key);
              if (!existing || orgId !== tenant.orgId) {
                return { rows: [] };
              }
              const updated: TaskReportRow = {
                ...existing,
                status: "cancelled",
                current_step: "cancelled",
                refusal_reason: reason,
                status_message: reason,
                elicitation_json: null,
                updated_at: new Date().toISOString(),
              };
              store.set(key, updated);
              return { rows: [updated] };
            }

            return { rows: [] };
          },
        };
        return fn(fakeClient as unknown as Parameters<typeof fn>[0]);
      },
    );
  });

  function makeMockEnv(): Env {
    return {
      ...env,
      SALES_REPORT_WORKFLOW: {
        create: async ({ id }: { id: string }) => ({
          id,
          status: async () => ({ status: "running" }),
        }),
        get: async (id: string) => ({
          id,
          status: async () => ({
            status: terminatedIds.includes(id) ? "terminated" : "running",
          }),
          terminate: async () => {
            terminatedIds.push(id);
          },
          sendEvent: async ({
            type,
            payload,
          }: {
            type: string;
            payload: unknown;
          }) => {
            sentEvents.push({ id, type, payload });
          },
        }),
      } as unknown as Workflow,
    };
  }

  it("resolves 1-year and multi-year ranges cleanly", () => {
    const oneYear = resolveReportRange({ year: 2026 });
    expect(oneYear).toEqual({
      year: 2026,
      startDate: "2026-01-01",
      endDate: "2027-01-01",
    });

    const eighteenMonths = resolveReportRange({
      startDate: "2025-01-01",
      endDate: "2026-07-01",
    });
    const days = Math.round(
      (Date.parse(eighteenMonths.endDate) -
        Date.parse(eighteenMonths.startDate)) /
        86_400_000,
    );
    expect(days).toBeGreaterThan(LARGE_REPORT_MAX_DAYS);
  });

  it("creates a task handle, refuses cross-tenant tasks/get and tasks/cancel, and terminates on cancel", async () => {
    const mockEnv = makeMockEnv();
    const callerA: TenantContext = {
      orgId: "org-alpha-14",
      userId: "user-alpha-14",
      role: "member",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };
    const callerB: TenantContext = {
      orgId: "org-beta-14",
      userId: "user-beta-14",
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };

    const startRes = await maybeHandleTaskRpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "generate_sales_report",
          arguments: { year: 2026 },
          task: { ttl: 60000 },
        },
      },
      callerA,
      mockEnv,
    );
    expect(startRes).not.toBeNull();
    const startJson = (await startRes!.json()) as {
      result: { task: { taskId: string; status: string } };
    };
    const taskId = startJson.result.task.taskId;
    expect(taskId).toMatch(/^rpt-/);
    expect(startJson.result.task.status).toBe("working");

    // Another company cannot read or cancel the task (same error as non-existent ID).
    const crossGetRes = await maybeHandleTaskRpc(
      { jsonrpc: "2.0", id: 2, method: "tasks/get", params: { taskId } },
      callerB,
      mockEnv,
    );
    const crossGetJson = (await crossGetRes!.json()) as {
      error: { code: number; message: string };
    };
    expect(crossGetJson.error.message).toBe("Task not found.");

    const missingGetRes = await maybeHandleTaskRpc(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tasks/get",
        params: { taskId: "rpt-does-not-exist" },
      },
      callerB,
      mockEnv,
    );
    const missingGetJson = (await missingGetRes!.json()) as {
      error: { code: number; message: string };
    };
    expect(crossGetJson.error).toEqual(missingGetJson.error);

    const crossCancelRes = await maybeHandleTaskRpc(
      { jsonrpc: "2.0", id: 4, method: "tasks/cancel", params: { taskId } },
      callerB,
      mockEnv,
    );
    const crossCancelJson = (await crossCancelRes!.json()) as {
      error: { message: string };
    };
    expect(crossCancelJson.error.message).toBe("Task not found.");
    expect(terminatedIds).toEqual([]);

    // Owner company cancels the task -> terminates the Workflow instance.
    const cancelRes = await maybeHandleTaskRpc(
      { jsonrpc: "2.0", id: 5, method: "tasks/cancel", params: { taskId } },
      callerA,
      mockEnv,
    );
    const cancelJson = (await cancelRes!.json()) as {
      result: { taskId: string; status: string };
    };
    expect(cancelJson.result.taskId).toBe(taskId);
    expect(cancelJson.result.status).toBe("cancelled");
    expect(terminatedIds).toEqual([taskId]);
  });

  it("cancels an input_required task if the starter user was removed from the company", async () => {
    const orgId = "org-step14-runtime";
    const starterId = "user-starter-14";
    const otherUserId = "user-other-14";

    await seedOrgMember(
      env.DB,
      orgId,
      starterId,
      "starter14@example.com",
      "member",
    );
    await seedOrgMember(
      env.DB,
      orgId,
      otherUserId,
      "other14@example.com",
      "admin",
    );

    const mockEnv = makeMockEnv();
    const starter: TenantContext = {
      orgId,
      userId: starterId,
      role: "member",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };
    const otherUser: TenantContext = {
      orgId,
      userId: otherUserId,
      role: "admin",
      tier: "shared",
      dbBinding: "HYPERDRIVE",
    };

    const taskId = "rpt-large-wait-1";
    const now = new Date().toISOString();
    store.set(`${orgId}:${taskId}`, {
      org_id: orgId,
      report_id: taskId,
      started_by: starterId,
      year: 2025,
      start_date: "2025-01-01",
      end_date: "2026-07-01",
      status: "input_required",
      current_step: "input_required",
      progress_percent: 20,
      status_message: "Report covers 546 days. Confirm to continue.",
      total_orders: 0,
      total_revenue_cents: "0",
      summary_json: null,
      elicitation_json: {
        mode: "form",
        message: "Confirm large report",
        rangeDays: 546,
        totalLines: 1200,
        requestedSchema: {
          type: "object",
          properties: {
            confirm: {
              type: "boolean",
              title: "Confirm large report",
              description: "Proceed",
              default: true,
            },
          },
          required: ["confirm"],
        },
      },
      refusal_reason: null,
      error_message: null,
      created_at: now,
      updated_at: now,
    });

    // Different user in the same company cannot answer the starter's prompt.
    const wrongUserRes = await maybeHandleTaskRpc(
      {
        jsonrpc: "2.0",
        id: 10,
        method: "tasks/update",
        params: { taskId, action: "accept", content: { confirm: true } },
      },
      otherUser,
      mockEnv,
    );
    const wrongUserJson = (await wrongUserRes!.json()) as {
      error: { code: number; message: string };
    };
    expect(wrongUserJson.error.code).toBe(-32001);

    // Remove the starter from D1 while the task waits in input_required.
    await env.DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(orgId, starterId)
      .run();

    const check = await verifyStarterMembership(env.DB, orgId, starterId);
    expect(check.allowed).toBe(false);

    const removedRes = await maybeHandleTaskRpc(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tasks/update",
        params: { taskId, action: "accept", content: { confirm: true } },
      },
      starter,
      mockEnv,
    );
    const removedJson = (await removedRes!.json()) as {
      result: { taskId: string; status: string; statusMessage: string };
    };
    expect(removedJson.result.status).toBe("cancelled");
    expect(removedJson.result.statusMessage).toContain("no longer a member");
    expect(terminatedIds).toContain(taskId);
    expect(sentEvents).toHaveLength(0);
  });
});
