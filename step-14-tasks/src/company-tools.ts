import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { tenantKey, type TenantContext } from "./tenant";
import { enforceWriteRateLimit } from "./user-state";

const DEFAULT_SETTINGS = {
  currency: "USD",
  fiscalYearStart: 1,
  salesThreshold: 1000,
};

interface CompanySettings {
  currency: string;
  fiscalYearStart: number;
  salesThreshold: number;
  updatedAt: string | null;
}

const listMyCompaniesOutputSchema = z.object({
  activeOrgId: z.string(),
  companies: z.array(
    z.object({
      orgId: z.string(),
      name: z.string(),
      slug: z.string(),
      role: z.string(),
      tier: z.enum(["shared", "enterprise"]),
      isActive: z.boolean(),
    }),
  ),
  note: z.string(),
});

const companySettingsOutputSchema = z.object({
  orgId: z.string(),
  currency: z.string(),
  fiscalYearStart: z.number().int(),
  salesThreshold: z.number(),
  updatedAt: z.string().nullable(),
  source: z.enum(["cache", "database", "default"]),
});

const updateCompanySettingsInputSchema = z.object({
  currency: z
    .string()
    .trim()
    .min(3, "Currency must be at least 3 characters (e.g. USD).")
    .max(10, "Currency cannot exceed 10 characters.")
    .transform((val) => val.toUpperCase())
    .optional(),
  fiscalYearStart: z
    .number()
    .int()
    .min(1, "Fiscal year start month must be between 1 and 12.")
    .max(12, "Fiscal year start month must be between 1 and 12.")
    .optional(),
  salesThreshold: z
    .number()
    .min(0, "Sales threshold cannot be negative.")
    .optional(),
});

const inviteMemberInputSchema = z.object({
  email: z.string().trim().email("Must be a valid email address."),
  role: z.enum(["member", "admin"]).default("member"),
});

const inviteMemberOutputSchema = z.object({
  invitationId: z.string(),
  orgId: z.string(),
  email: z.string(),
  role: z.enum(["member", "admin"]),
  status: z.string(),
  expiresAt: z.string(),
  acceptUrl: z.string(),
  note: z.string(),
});

const removeMemberInputSchema = z.object({
  email: z.string().trim().email("Must be a valid email address."),
});

const removeMemberOutputSchema = z.object({
  orgId: z.string(),
  removedEmail: z.string(),
  removedUserId: z.string(),
  removed: z.boolean(),
});

type ToolErrorFn = (message: string) => {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
};

export function registerCompanyTools(
  server: McpServer,
  getRequiredTenant: () => TenantContext,
  toolError: ToolErrorFn,
): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List all companies you belong to and show which one is active for this connection. To work in another company, disconnect and reconnect to choose it.",
      inputSchema: z.object({}),
      outputSchema: listMyCompaniesOutputSchema,
      annotations: {
        title: "List My Companies",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = getRequiredTenant();

      const result = await env.DB.prepare(
        `SELECT o.id AS orgId, o.name AS name, o.slug AS slug, m.role AS role,
                COALESCE(t.tier, 'shared') AS tier
         FROM member m
         INNER JOIN organization o ON o.id = m.organizationId
         LEFT JOIN tenants t ON t.org_id = o.id
         WHERE m.userId = ?
         ORDER BY o.createdAt ASC, o.id ASC`,
      )
        .bind(ctx.userId)
        .all<{
          orgId: string;
          name: string;
          slug: string;
          role: string;
          tier: string;
        }>();

      const companies = (result.results ?? []).map((row) => ({
        orgId: row.orgId,
        name: row.name,
        slug: row.slug,
        role: row.role,
        tier: (row.tier === "enterprise" ? "enterprise" : "shared") as
          | "shared"
          | "enterprise",
        isActive: row.orgId === ctx.orgId,
      }));

      const note =
        "A token speaks for one company for its entire lifetime. To work in another company, reconnect this MCP server and select that company.";

      const lines = [
        `Your companies (${companies.length}):`,
        ...companies.map(
          (c) =>
            `- ${c.name} (${c.role}, ${c.tier})${c.isActive ? " [ACTIVE]" : ""}`,
        ),
        "",
        note,
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          activeOrgId: ctx.orgId,
          companies,
          note,
        },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Read your active company's settings (currency, fiscal year start month, sales threshold). Cached in Workers KV under a tenant-scoped key.",
      inputSchema: z.object({}),
      outputSchema: companySettingsOutputSchema,
      annotations: {
        title: "Get Company Settings",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const ctx = getRequiredTenant();
      const cacheKey = tenantKey(ctx, "settings");
      const kv = (env as unknown as { KV?: KVNamespace }).KV;

      if (kv) {
        const cached = await kv.get<CompanySettings>(cacheKey, "json");
        if (cached) {
          return {
            content: [
              {
                type: "text",
                text: `Company settings (cached): currency=${cached.currency}, fiscalYearStart=${cached.fiscalYearStart}, salesThreshold=${cached.salesThreshold}`,
              },
            ],
            structuredContent: {
              orgId: ctx.orgId,
              ...cached,
              source: "cache" as const,
            },
          };
        }
      }

      const row = await forTenant(ctx, async (client) => {
        const res = await client.query<{
          currency: string;
          fiscal_year_start: number;
          sales_threshold: string;
          updated_at: Date;
        }>(
          `SELECT currency, fiscal_year_start, sales_threshold::text, updated_at
           FROM public.company_settings
           WHERE org_id = $1
           LIMIT 1`,
          [ctx.orgId],
        );
        return res.rows[0] ?? null;
      });

      const settings: CompanySettings = row
        ? {
            currency: row.currency,
            fiscalYearStart: Number(row.fiscal_year_start),
            salesThreshold: Number(row.sales_threshold),
            updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
          }
        : {
            ...DEFAULT_SETTINGS,
            updatedAt: null,
          };

      const source = row ? ("database" as const) : ("default" as const);

      if (kv && row) {
        await kv.put(cacheKey, JSON.stringify(settings), { expirationTtl: 300 });
      }

      return {
        content: [
          {
            type: "text",
            text: `Company settings (${source}): currency=${settings.currency}, fiscalYearStart=${settings.fiscalYearStart}, salesThreshold=${settings.salesThreshold}`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          ...settings,
          source,
        },
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Admin-only tool to update your active company's currency, fiscal year start month, or sales threshold. Clears the KV settings cache on update.",
      inputSchema: updateCompanySettingsInputSchema,
      outputSchema: companySettingsOutputSchema,
      annotations: {
        title: "Update Company Settings",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ currency, fiscalYearStart, salesThreshold }) => {
      const ctx = getRequiredTenant();
      const rateLimitError = await enforceWriteRateLimit(ctx);
      if (rateLimitError) return rateLimitError;

      if (ctx.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can update company settings.",
        );
      }

      if (
        currency === undefined &&
        fiscalYearStart === undefined &&
        salesThreshold === undefined
      ) {
        return toolError(
          "Provide at least one setting to update: currency, fiscalYearStart, or salesThreshold.",
        );
      }

      const updated = await forTenant(ctx, async (client) => {
        const currentRes = await client.query<{
          currency: string;
          fiscal_year_start: number;
          sales_threshold: string;
        }>(
          `SELECT currency, fiscal_year_start, sales_threshold::text
           FROM public.company_settings
           WHERE org_id = $1
           LIMIT 1`,
          [ctx.orgId],
        );
        const current = currentRes.rows[0];
        const nextCurrency = currency ?? current?.currency ?? DEFAULT_SETTINGS.currency;
        const nextFiscalStart =
          fiscalYearStart ??
          (current ? Number(current.fiscal_year_start) : DEFAULT_SETTINGS.fiscalYearStart);
        const nextThreshold =
          salesThreshold ??
          (current ? Number(current.sales_threshold) : DEFAULT_SETTINGS.salesThreshold);

        const upsertRes = await client.query<{
          currency: string;
          fiscal_year_start: number;
          sales_threshold: string;
          updated_at: Date;
        }>(
          `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (org_id) DO UPDATE
             SET currency = EXCLUDED.currency,
                 fiscal_year_start = EXCLUDED.fiscal_year_start,
                 sales_threshold = EXCLUDED.sales_threshold,
                 updated_at = NOW()
           RETURNING currency, fiscal_year_start, sales_threshold::text, updated_at`,
          [ctx.orgId, nextCurrency, nextFiscalStart, nextThreshold],
        );
        return upsertRes.rows[0];
      });

      const kv = (env as unknown as { KV?: KVNamespace }).KV;
      if (kv) {
        await kv.delete(tenantKey(ctx, "settings"));
      }

      const result: CompanySettings = {
        currency: updated.currency,
        fiscalYearStart: Number(updated.fiscal_year_start),
        salesThreshold: Number(updated.sales_threshold),
        updatedAt: updated.updated_at
          ? new Date(updated.updated_at).toISOString()
          : new Date().toISOString(),
      };

      return {
        content: [
          {
            type: "text",
            text: `Updated company settings: currency=${result.currency}, fiscalYearStart=${result.fiscalYearStart}, salesThreshold=${result.salesThreshold}.`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          ...result,
          source: "database" as const,
        },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member",
      description:
        "Admin-only tool to invite a user by email to your active company. Returns an acceptance URL (this server does not send email).",
      inputSchema: inviteMemberInputSchema,
      outputSchema: inviteMemberOutputSchema,
      annotations: {
        title: "Invite Company Member",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      const ctx = getRequiredTenant();
      const rateLimitError = await enforceWriteRateLimit(ctx);
      if (rateLimitError) return rateLimitError;

      if (ctx.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can invite new members.",
        );
      }

      const normalizedEmail = email.toLowerCase();
      const existingMember = await env.DB.prepare(
        `SELECT m.id
         FROM member m
         INNER JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ? AND lower(u.email) = ?
         LIMIT 1`,
      )
        .bind(ctx.orgId, normalizedEmail)
        .first<{ id: string }>();

      if (existingMember) {
        return toolError(
          `${normalizedEmail} is already a member of this company.`,
        );
      }

      const invitationId = crypto.randomUUID();
      const expiresAt = new Date(
        Date.now() + 7 * 24 * 60 * 60 * 1000,
      ).toISOString();
      const createdAt = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId, createdAt)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
        .bind(
          invitationId,
          ctx.orgId,
          normalizedEmail,
          role,
          expiresAt,
          ctx.userId,
          createdAt,
        )
        .run();

      const origin = new URL(env.BETTER_AUTH_URL).origin;
      const acceptUrl = `${origin}/accept-invitation?id=${encodeURIComponent(invitationId)}`;
      const note =
        "This server sends no email. Share acceptUrl with the invitee; they must sign in with the matching email to accept.";

      return {
        content: [
          {
            type: "text",
            text: `Created invitation for ${normalizedEmail} (${role}).\nAccept URL: ${acceptUrl}\n${note}`,
          },
        ],
        structuredContent: {
          invitationId,
          orgId: ctx.orgId,
          email: normalizedEmail,
          role,
          status: "pending",
          expiresAt,
          acceptUrl,
          note,
        },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member",
      description:
        "Admin-only tool to remove a member from your active company. Their existing MCP token stops working on their very next call.",
      inputSchema: removeMemberInputSchema,
      outputSchema: removeMemberOutputSchema,
      annotations: {
        title: "Remove Company Member",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      const ctx = getRequiredTenant();
      const rateLimitError = await enforceWriteRateLimit(ctx);
      if (rateLimitError) return rateLimitError;

      if (ctx.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can remove members.",
        );
      }

      const normalizedEmail = email.toLowerCase();
      const target = await env.DB.prepare(
        `SELECT m.id AS memberId, m.userId AS userId, m.role AS role
         FROM member m
         INNER JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ? AND lower(u.email) = ?
         LIMIT 1`,
      )
        .bind(ctx.orgId, normalizedEmail)
        .first<{ memberId: string; userId: string; role: string }>();

      if (!target) {
        return toolError(
          `No member with email ${normalizedEmail} was found in this company.`,
        );
      }

      if (target.role === "admin" || target.role === "owner") {
        const adminCountRow = await env.DB.prepare(
          `SELECT COUNT(*) AS count
           FROM member
           WHERE organizationId = ? AND role IN ('admin', 'owner')`,
        )
          .bind(ctx.orgId)
          .first<{ count: number }>();

        if ((adminCountRow?.count ?? 0) <= 1) {
          return toolError(
            "Cannot remove the last company admin. Promote another member to admin first.",
          );
        }
      }

      await env.DB.prepare(
        "DELETE FROM member WHERE id = ? AND organizationId = ?",
      )
        .bind(target.memberId, ctx.orgId)
        .run();

      return {
        content: [
          {
            type: "text",
            text: `Removed ${normalizedEmail} from this company. Any active MCP token they hold will be rejected on their next request.`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          removedEmail: normalizedEmail,
          removedUserId: target.userId,
          removed: true,
        },
      };
    },
  );
}
