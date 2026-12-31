import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export const WRITE_RATE_LIMIT_MAX = 20;
export const WRITE_RATE_LIMIT_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_DRAFT_ITEMS = 50;

export interface DraftOrderItem {
  productId: string;
  quantity: number;
}

export interface DraftOrder {
  customerId: string | null;
  orderDate: string | null;
  items: DraftOrderItem[];
  updatedAt: string | null;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface AddToDraftInput {
  customerId?: string;
  orderDate?: string;
  items: DraftOrderItem[];
}

export interface AddToDraftResult {
  ok: true;
  draft: DraftOrder;
}

export interface AddToDraftError {
  ok: false;
  message: string;
}

/**
 * Per-user Durable Object holding short-lived draft order state and an exact
 * per-user write-tool rate limit, backed by SQLite storage.
 */
export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS draft_order (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          customer_id TEXT,
          order_date TEXT,
          items_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS write_calls (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          called_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_write_calls_called_at
          ON write_calls (called_at);
      `);
    });
  }

  /**
   * Check and record a write-tool call against the 20-calls/minute sliding window.
   * Synchronous SQLite execution inside the single-threaded DO ensures two
   * concurrent calls cannot both slip past the limit.
   */
  checkAndRecordWriteLimit(now = Date.now()): RateLimitResult {
    const cutoff = now - WRITE_RATE_LIMIT_WINDOW_MS;
    this.ctx.storage.sql.exec(
      "DELETE FROM write_calls WHERE called_at <= ?",
      cutoff,
    );

    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM write_calls")
      .one();
    const count = countRow?.cnt ?? 0;

    if (count >= WRITE_RATE_LIMIT_MAX) {
      const oldestRow = this.ctx.storage.sql
        .exec<{ oldest: number | null }>(
          "SELECT MIN(called_at) AS oldest FROM write_calls",
        )
        .one();
      const oldest = oldestRow?.oldest ?? now;
      const retryAfterMs = Math.max(1000, oldest + WRITE_RATE_LIMIT_WINDOW_MS - now);
      return {
        allowed: false,
        limit: WRITE_RATE_LIMIT_MAX,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    this.ctx.storage.sql.exec(
      "INSERT INTO write_calls (called_at) VALUES (?)",
      now,
    );

    return {
      allowed: true,
      limit: WRITE_RATE_LIMIT_MAX,
      remaining: WRITE_RATE_LIMIT_MAX - (count + 1),
      retryAfterSeconds: 0,
    };
  }

  getDraft(): DraftOrder {
    const rows = this.ctx.storage.sql
      .exec<{
        customer_id: string | null;
        order_date: string | null;
        items_json: string;
        updated_at: number;
      }>("SELECT customer_id, order_date, items_json, updated_at FROM draft_order WHERE id = 1")
      .toArray();

    if (rows.length === 0) {
      return {
        customerId: null,
        orderDate: null,
        items: [],
        updatedAt: null,
      };
    }

    const row = rows[0]!;
    let items: DraftOrderItem[] = [];
    try {
      const parsed = JSON.parse(row.items_json);
      if (Array.isArray(parsed)) {
        items = parsed;
      }
    } catch {
      items = [];
    }

    return {
      customerId: row.customer_id,
      orderDate: row.order_date,
      items,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async addToDraft(
    input: AddToDraftInput,
    now = Date.now(),
  ): Promise<AddToDraftResult | AddToDraftError> {
    const current = this.getDraft();
    const mergedMap = new Map<string, number>();

    for (const item of current.items) {
      mergedMap.set(item.productId, item.quantity);
    }
    for (const item of input.items) {
      const existing = mergedMap.get(item.productId) ?? 0;
      mergedMap.set(item.productId, existing + item.quantity);
    }

    const mergedItems: DraftOrderItem[] = Array.from(mergedMap.entries()).map(
      ([productId, quantity]) => ({ productId, quantity }),
    );

    if (mergedItems.length > MAX_DRAFT_ITEMS) {
      return {
        ok: false,
        message: `A draft order cannot exceed ${MAX_DRAFT_ITEMS} distinct line items.`,
      };
    }

    const customerId = input.customerId ?? current.customerId;
    const orderDate = input.orderDate ?? current.orderDate;

    this.ctx.storage.sql.exec(
      `INSERT INTO draft_order (id, customer_id, order_date, items_json, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         customer_id = excluded.customer_id,
         order_date = excluded.order_date,
         items_json = excluded.items_json,
         updated_at = excluded.updated_at`,
      customerId,
      orderDate,
      JSON.stringify(mergedItems),
      now,
    );

    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);

    return {
      ok: true,
      draft: {
        customerId,
        orderDate,
        items: mergedItems,
        updatedAt: new Date(now).toISOString(),
      },
    };
  }

  async clearDraft(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM draft_order WHERE id = 1");
    await this.ctx.storage.deleteAlarm();
  }

  async alarm(): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<{ updated_at: number }>(
        "SELECT updated_at FROM draft_order WHERE id = 1",
      )
      .toArray();

    if (rows.length === 0) {
      return;
    }

    const updatedAt = rows[0]!.updated_at;
    const expiresAt = updatedAt + DRAFT_TTL_MS;
    if (Date.now() >= expiresAt) {
      this.ctx.storage.sql.exec("DELETE FROM draft_order WHERE id = 1");
    } else {
      await this.ctx.storage.setAlarm(expiresAt);
    }
  }
}

/**
 * Resolve the Durable Object stub for the signed-in user.
 * The object name is always derived from the verified orgId and userId,
 * never from tool arguments, so users in different companies never collide.
 */
export function getUserStateStub(
  caller: Pick<TenantContext, "orgId" | "userId">,
  bindings: Env = env,
): DurableObjectStub<UserState> {
  const objectName = tenantObjectName(caller, "user", caller.userId);
  const namespace = bindings.USER_STATE as unknown as DurableObjectNamespace<UserState>;
  const id = namespace.idFromName(objectName);
  return namespace.get(id);
}

/**
 * Enforce the per-user write-tool rate limit (20 calls/minute).
 * Returns null when allowed, or a recoverable MCP toolError when exceeded.
 */
export async function enforceWriteRateLimit(
  caller: Pick<TenantContext, "orgId" | "userId">,
  bindings: Env = env,
): Promise<{
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} | null> {
  const stub = getUserStateStub(caller, bindings);
  const result = await stub.checkAndRecordWriteLimit();
  if (result.allowed) {
    return null;
  }

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Rate limit exceeded: you can make at most ${result.limit} write-tool calls per minute. Please wait ${result.retryAfterSeconds} second(s) and try again.`,
      },
    ],
  };
}
