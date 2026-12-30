/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import {
  MAX_CSV_BYTES,
  MAX_CSV_ROWS,
  orderImportBatchMessageSchema,
  parseOrdersCsv,
} from "../src/import-schema";
import { handleOrderImportsBatch } from "../src/import-consumer";
import { createTenantEnvelope } from "../src/tenant";

interface EnvWithTestMigrations extends Env {
  TEST_MIGRATIONS: D1Migration[];
}

function makeMockBatch(
  queue: string,
  bodies: unknown[],
): {
  batch: MessageBatch<unknown>;
  acks: number[];
  retries: Array<{ index: number; delaySeconds?: number }>;
} {
  const acks: number[] = [];
  const retries: Array<{ index: number; delaySeconds?: number }> = [];
  const messages = bodies.map((body, index) => ({
    id: `msg-${index + 1}`,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: () => {
      acks.push(index);
    },
    retry: (opts?: QueueRetryOptions) => {
      retries.push({ index, delaySeconds: opts?.delaySeconds });
    },
  }));

  const batch = {
    queue,
    messages: messages as unknown as MessageBatch<unknown>["messages"],
    ackAll: () => {
      messages.forEach((_, idx) => acks.push(idx));
    },
    retryAll: (opts?: QueueRetryOptions) => {
      messages.forEach((_, idx) =>
        retries.push({ index: idx, delaySeconds: opts?.delaySeconds }),
      );
    },
  } as unknown as MessageBatch<unknown>;

  return { batch, acks, retries };
}

describe("Step 12: Bulk Order Imports & Queues", () => {
  beforeAll(async () => {
    const testEnv = env as EnvWithTestMigrations;
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it("parses valid CSV rows with 1-based row numbers", () => {
    const csv = [
      "customer_email,product_name,quantity,order_date",
      "alice@example.com,Widget A,3,2026-12-01",
      '"bob@example.com","Gadget, Pro",10,2026-12-02',
    ].join("\n");

    const result = parseOrdersCsv(csv);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rows).toEqual([
        {
          rowNumber: 1,
          customerEmail: "alice@example.com",
          productName: "Widget A",
          quantity: "3",
          orderDate: "2026-12-01",
        },
        {
          rowNumber: 2,
          customerEmail: "bob@example.com",
          productName: "Gadget, Pro",
          quantity: "10",
          orderDate: "2026-12-02",
        },
      ]);
    }
  });

  it("rejects CSV with wrong header or missing data rows", () => {
    const badHeader = parseOrdersCsv(
      "email,product,qty,date\na@b.com,Widget,1,2026-12-01",
    );
    expect(badHeader.ok).toBe(false);
    if (!badHeader.ok) {
      expect(badHeader.error).toContain("Invalid CSV header");
    }

    const headerOnly = parseOrdersCsv(
      "customer_email,product_name,quantity,order_date\n",
    );
    expect(headerOnly.ok).toBe(false);
  });

  it("enforces CSV byte size and row count limits", () => {
    const oversized =
      "customer_email,product_name,quantity,order_date\n" +
      "a@b.com,Widget,1,2026-12-01\n".repeat(4000);
    expect(new TextEncoder().encode(oversized).byteLength).toBeGreaterThan(
      MAX_CSV_BYTES,
    );
    const sizeResult = parseOrdersCsv(oversized);
    expect(sizeResult.ok).toBe(false);

    const tooManyRows =
      "customer_email,product_name,quantity,order_date\n" +
      Array.from({ length: MAX_CSV_ROWS + 1 }, () => "a@b.com,W,1,2026-12-01").join(
        "\n",
      );
    const rowResult = parseOrdersCsv(tooManyRows);
    expect(rowResult.ok).toBe(false);
  });

  it("validates queue message shape with tenant envelope", () => {
    const envelope = createTenantEnvelope({
      orgId: "org-1",
      userId: "user-1",
    });
    const parsed = orderImportBatchMessageSchema.safeParse({
      importId: "imp-abc123",
      tenant: envelope,
      rows: [
        {
          rowNumber: 1,
          customerEmail: "alice@example.com",
          productName: "Widget A",
          quantity: "2",
          orderDate: "2026-12-01",
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("acks malformed queue messages instead of retrying forever", async () => {
    const { batch, acks, retries } = makeMockBatch(
      "learn-mcp-step-12-order-imports",
      [{ bad: "payload" }],
    );

    await handleOrderImportsBatch(batch, env);
    expect(acks).toEqual([0]);
    expect(retries).toEqual([]);
  });
});
