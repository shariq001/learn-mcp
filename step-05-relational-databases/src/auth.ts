import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import type { JWTPayload } from "jose";
import { fetchClientMetadataResource } from "./auth-network";

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
}

export type CompanyRole = "admin" | "member";

export interface CallerContext {
  userId: string;
  orgId: string;
  role: CompanyRole;
}

const DISALLOWED_PLACEHOLDER_SECRETS = new Set([
  "replace-me-with-32-char-secret",
  "replace-with-at-least-32-character-random-secret",
]);

function slugifyOrgName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = crypto.randomUUID().slice(0, 8);
  return `${base || "company"}-${suffix}`;
}

async function findFirstMembershipId(
  db: D1Database,
  userId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1",
    )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId ?? null;
}

async function ensurePersonalCompany(
  db: D1Database,
  user: { id: string; email: string; name?: string | null },
): Promise<string> {
  const existingOrgId = await findFirstMembershipId(db, user.id);
  if (existingOrgId) return existingOrgId;

  const orgId = crypto.randomUUID();
  const memberId = crypto.randomUUID();
  const displayName =
    user.name?.trim() || user.email.split("@")[0] || "Personal";
  const orgName = `${displayName}'s Company`;
  const slug = slugifyOrgName(displayName);
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)",
      )
      .bind(orgId, orgName, slug, now),
    db
      .prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(memberId, orgId, user.id, "admin", now),
  ]);
  return orgId;
}

/**
 * Shared Better Auth configuration builder. Accepts an optional D1 database so
 * both the Cloudflare Worker runtime and the offline schema CLI can load it.
 */
export function buildAuthOptions(options: {
  database?: BetterAuthOptions["database"];
  db?: D1Database;
  baseURL: string;
  secret: string;
}): BetterAuthOptions {
  const originUrl = new URL(options.baseURL);
  const origin = originUrl.origin;
  const isLocalOrigin =
    originUrl.hostname === "localhost" || originUrl.hostname === "127.0.0.1";
  const resource = `${origin}/mcp`;

  return {
    baseURL: options.baseURL,
    secret: options.secret,
    database: options.database,
    trustedOrigins: [
      origin,
      ...(isLocalOrigin ? ["http://localhost:8787", "http://127.0.0.1:8787"] : []),
      "https://*.okta.com",
      "https://*.oktapreview.com",
      "https://login.microsoftonline.com",
    ],
    emailAndPassword: {
      enabled: true,
    },
    // Prevent leaking session JWTs via /token and block member directory exposure to non-admins.
    disabledPaths: [
      "/token",
      "/organization/list-members",
      "/organization/get-full-organization",
      "/organization/list-invitations",
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user, ctx) => {
            if (!options.db) return;

            // Only skip personal-company creation when provisioning inside an SSO callback
            // backed by a domain-verified, organization-linked SSO provider.
            const emailDomain = user.email.split("@")[1]?.toLowerCase() ?? "";
            if (ctx?.path?.startsWith("/sso/") && emailDomain) {
              const ssoProvider = await options.db
                .prepare(
                  "SELECT organizationId FROM ssoProvider WHERE lower(domain) = ? AND domainVerified = 1 AND organizationId IS NOT NULL LIMIT 1",
                )
                .bind(emailDomain)
                .first<{ organizationId: string }>();
              if (ssoProvider) return;
            }

            await ensurePersonalCompany(options.db, user);
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            if (!options.db) return;
            const currentOrgId = (session as { activeOrganizationId?: string | null })
              .activeOrganizationId;
            if (currentOrgId) return;

            let orgId = await findFirstMembershipId(options.db, session.userId);
            if (!orgId && !ctx?.path?.startsWith("/sso/")) {
              const user = await options.db
                .prepare("SELECT id, email, name FROM user WHERE id = ? LIMIT 1")
                .bind(session.userId)
                .first<{ id: string; email: string; name: string | null }>();
              if (user) {
                orgId = await ensurePersonalCompany(options.db, user);
              }
            }

            if (!orgId) return;
            return {
              data: {
                ...session,
                activeOrganizationId: orgId,
              },
            };
          },
        },
      },
    },
    plugins: [
      jwt({
        disableSettingJwtHeader: true,
      }),
      organization({
        creatorRole: "admin",
      }),
      sso({
        domainVerification: {
          enabled: true,
        },
        organizationProvisioning: {
          disabled: false,
          // Keep authorization in our server: SSO proves identity, never admin rights.
          defaultRole: "member",
        },
      }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource,
        // Better Auth is instantiated per request with env.DB in Workers.
        resourceSeedScope: "process",
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationRequirePKCE: true,
        clientRegistrationDefaultApplicationType: "infer",
        scopes: ["openid", "profile", "email", "offline_access"],
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            if (!isContinuation) {
              return true;
            }
            const activeOrgId = (session as { activeOrganizationId?: string | null })
              .activeOrganizationId;
            if (!activeOrgId) return true;
            if (!options.db) return false;
            const membership = await options.db
              .prepare(
                "SELECT organizationId FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
              )
              .bind(activeOrgId, user.id)
              .first<{ organizationId: string }>();
            return !membership;
          },
          consentReferenceId: async ({ session }) => {
            const activeOrgId = (session as { activeOrganizationId?: string | null })
              .activeOrganizationId;
            return activeOrgId || undefined;
          },
        },
        customAccessTokenClaims: async ({ referenceId }) => {
          return referenceId ? { org_id: referenceId } : {};
        },
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  };
}

export function createAuth(env: AuthEnv) {
  if (
    !env.BETTER_AUTH_SECRET ||
    env.BETTER_AUTH_SECRET.length < 32 ||
    DISALLOWED_PLACEHOLDER_SECRETS.has(env.BETTER_AUTH_SECRET.trim())
  ) {
    throw new Error(
      "BETTER_AUTH_SECRET must be set to a unique random string of at least 32 characters.",
    );
  }

  return betterAuth(
    buildAuthOptions({
      database: env.DB,
      db: env.DB,
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
    }),
  );
}

/**
 * Resolve verified caller identity from JWT claims and check live company
 * membership + role in D1 on every request.
 */
export async function resolveCallerContext(
  db: D1Database,
  claims: JWTPayload,
): Promise<CallerContext | null> {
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

  return {
    userId,
    orgId,
    role,
  };
}
