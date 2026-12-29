import type { JWTPayload } from "jose";

export type CompanyRole = "admin" | "member";
export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: CompanyRole;
  tier: TenantTier;
  dbBinding: string;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

interface TenantRow {
  tier: string;
  db_binding: string;
}

function assertNonEmptySegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  if (trimmed.includes(":")) {
    throw new Error(`${label} must not contain ':'.`);
  }
  return trimmed;
}

/**
 * Build a tenant-scoped Workers KV key: `org:<orgId>:<part1>:<part2>...`.
 * Ensures two companies can never collide on a KV key.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one key part.");
  }
  const cleanParts = parts.map((part, idx) =>
    assertNonEmptySegment(part, `key part[${idx}]`),
  );
  return `org:${orgId}:${cleanParts.join(":")}`;
}

/**
 * Build a tenant-scoped Durable Object name: `org:<orgId>:<part1>:<part2>...`.
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  const segments = parts.length === 0 ? ["default"] : parts;
  const cleanParts = segments.map((part, idx) =>
    assertNonEmptySegment(part, `object name[${idx}]`),
  );
  return `org:${orgId}:${cleanParts.join(":")}`;
}

/**
 * Create a TenantEnvelope for background work (Queues, Workflows, Tasks, Events).
 */
export function createTenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  const userId = assertNonEmptySegment(ctx.userId, "userId");
  const cleanRequestId = assertNonEmptySegment(requestId, "requestId");
  return {
    orgId,
    userId,
    requestId: cleanRequestId,
  };
}

/**
 * Resolve verified caller identity from JWT claims and re-check live
 * membership, role, and tenant tier in D1 on every request.
 */
export async function resolveTenantContext(
  db: D1Database,
  claims: JWTPayload,
): Promise<TenantContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id.trim() : "";
  if (!userId || !orgId) {
    return null;
  }

  const membership = await db
    .prepare(
      "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) {
    return null;
  }

  const role: CompanyRole | null =
    membership.role === "admin" || membership.role === "owner"
      ? "admin"
      : membership.role === "member"
        ? "member"
        : null;
  if (!role) {
    return null;
  }

  let tier: TenantTier = "shared";
  let dbBinding = "HYPERDRIVE";

  try {
    const tenantRow = await db
      .prepare(
        "SELECT tier, db_binding FROM tenants WHERE org_id = ? LIMIT 1",
      )
      .bind(orgId)
      .first<TenantRow>();

    if (tenantRow) {
      tier = tenantRow.tier === "enterprise" ? "enterprise" : "shared";
      dbBinding = tenantRow.db_binding?.trim() || "HYPERDRIVE";
    }
  } catch {
    // Allow requests before migration 0004 is applied in isolated unit setups,
    // defaulting to the shared tier.
  }

  return {
    orgId,
    userId,
    role,
    tier,
    dbBinding,
  };
}
