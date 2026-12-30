/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import {
  computeSalesReportSummary,
  verifyPublishAuthority,
  type OrderLineRow,
} from "../src/sales-report-workflow";
import { createServer } from "../src/server";
import { createTenantEnvelope } from "../src/tenant";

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

describe("Step 13: Durable Sales Reports with Cloudflare Workflows", () => {
  beforeAll(async () => {
    const testEnv = env as EnvWithTestMigrations;
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it("computes deterministic summaries by month, product, and customer", () => {
    const lines: OrderLineRow[] = [
      {
        orderId: "ord-1",
        orderDate: "2026-01-15",
        customerId: "cust-1",
        customerName: "Acme Corp",
        productId: "prod-1",
        productName: "Widget",
        quantity: 2,
        lineTotalCents: 2000,
      },
      {
        orderId: "ord-1",
        orderDate: "2026-01-15",
        customerId: "cust-1",
        customerName: "Acme Corp",
        productId: "prod-2",
        productName: "Gadget",
        quantity: 1,
        lineTotalCents: 1500,
      },
      {
        orderId: "ord-2",
        orderDate: "2026-02-10",
        customerId: "cust-2",
        customerName: "Beta LLC",
        productId: "prod-1",
        productName: "Widget",
        quantity: 5,
        lineTotalCents: 5000,
      },
    ];

    const summary = computeSalesReportSummary(2026, lines);
    expect(summary.year).toBe(2026);
    expect(summary.totalOrders).toBe(2);
    expect(summary.totalRevenueCents).toBe(8500);
    expect(summary.byMonth).toEqual([
      { month: "2026-01", orders: 1, revenueCents: 3500 },
      { month: "2026-02", orders: 1, revenueCents: 5000 },
    ]);
    expect(summary.byProduct[0]).toEqual({
      productId: "prod-1",
      productName: "Widget",
      quantity: 7,
      revenueCents: 7000,
    });
    expect(summary.byCustomer[0]).toEqual({
      customerId: "cust-2",
      customerName: "Beta LLC",
      orders: 1,
      revenueCents: 5000,
    });
  });

  it("enforces authority at publish time and refuses demoted approvers or removed starters", async () => {
    const orgId = "org-step13-auth";
    const starterId = "user-starter-13";
    const approverId = "user-approver-13";

    await seedOrgMember(
      env.DB,
      orgId,
      starterId,
      "starter13@example.com",
      "member",
    );
    await seedOrgMember(
      env.DB,
      orgId,
      approverId,
      "approver13@example.com",
      "admin",
    );

    const allowedResult = await verifyPublishAuthority(
      env.DB,
      orgId,
      starterId,
      approverId,
    );
    expect(allowedResult.allowed).toBe(true);

    // Demote approver from admin to member between approval and publish.
    await env.DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?",
    )
      .bind(orgId, approverId)
      .run();

    const demotedResult = await verifyPublishAuthority(
      env.DB,
      orgId,
      starterId,
      approverId,
    );
    expect(demotedResult.allowed).toBe(false);
    expect(demotedResult.reason).toContain("no longer permitted");

    // Restore approver to admin, then remove starter from the company.
    await env.DB.prepare(
      "UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?",
    )
      .bind(orgId, approverId)
      .run();
    await env.DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(orgId, starterId)
      .run();

    const removedStarterResult = await verifyPublishAuthority(
      env.DB,
      orgId,
      starterId,
      approverId,
    );
    expect(removedStarterResult.allowed).toBe(false);
    expect(removedStarterResult.reason).toContain("starter is no longer a member");
  });

  it("builds tenant envelopes and creates the MCP server with report tools", () => {
    const envelope = createTenantEnvelope({
      orgId: "org-alpha",
      userId: "user-1",
    });
    expect(envelope.orgId).toBe("org-alpha");
    expect(envelope.userId).toBe("user-1");
    expect(envelope.requestId.length).toBeGreaterThan(0);

    const server = createServer();
    expect(server).toBeDefined();
  });
});
