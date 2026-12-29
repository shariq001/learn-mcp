import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  skillEntry,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";
import { forTenant } from "../db";
import { enforceWriteRateLimit } from "../user-state";
import { tenantKey, type TenantContext } from "../tenant";
import {
  PLAYBOOK_FIELD_MAX_LENGTH,
  buildCompanyPlaybookMarkdown,
  type CompanyPlaybook,
} from "./playbook-markdown";
import monthlySalesReviewSkillMd from "./v1/monthly-sales-review/SKILL.md?raw";

export {
  PLAYBOOK_FIELD_MAX_LENGTH,
  buildCompanyPlaybookMarkdown,
  type CompanyPlaybook,
};

const DEFAULT_PLAYBOOK = {
  salesTargets: "No custom sales targets configured yet.",
  productTerms: "No custom product terms configured yet.",
  signOffSteps: "Standard manager review before finalizing monthly reports.",
};

const updateCompanyPlaybookInputSchema = z.object({
  salesTargets: z
    .string()
    .trim()
    .max(
      PLAYBOOK_FIELD_MAX_LENGTH,
      `salesTargets cannot exceed ${PLAYBOOK_FIELD_MAX_LENGTH} characters.`,
    )
    .optional()
    .describe("Plain-text monthly/quarterly sales targets for this company (max 500 chars)."),
  productTerms: z
    .string()
    .trim()
    .max(
      PLAYBOOK_FIELD_MAX_LENGTH,
      `productTerms cannot exceed ${PLAYBOOK_FIELD_MAX_LENGTH} characters.`,
    )
    .optional()
    .describe("Plain-text product naming, pricing, or packaging notes (max 500 chars)."),
  signOffSteps: z
    .string()
    .trim()
    .max(
      PLAYBOOK_FIELD_MAX_LENGTH,
      `signOffSteps cannot exceed ${PLAYBOOK_FIELD_MAX_LENGTH} characters.`,
    )
    .optional()
    .describe("Plain-text approval and sign-off checklist for reviews or orders (max 500 chars)."),
});

const updateCompanyPlaybookOutputSchema = z.object({
  orgId: z.string(),
  salesTargets: z.string(),
  productTerms: z.string(),
  signOffSteps: z.string(),
  updatedAt: z.string(),
  note: z.string(),
});

type ToolErrorFn = (message: string) => {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
};

export async function getCompanyPlaybook(
  ctx: TenantContext,
): Promise<CompanyPlaybook> {
  const cacheKey = tenantKey(ctx, "playbook");
  const kv = (env as unknown as { KV?: KVNamespace }).KV;

  if (kv) {
    const cached = await kv.get<CompanyPlaybook>(cacheKey, "json");
    if (cached && cached.orgId === ctx.orgId) {
      return cached;
    }
  }

  const row = await forTenant(ctx, async (client) => {
    const res = await client.query<{
      sales_targets: string;
      product_terms: string;
      sign_off_steps: string;
      updated_at: Date;
    }>(
      `SELECT sales_targets, product_terms, sign_off_steps, updated_at
       FROM public.company_playbooks
       WHERE org_id = $1
       LIMIT 1`,
      [ctx.orgId],
    );
    return res.rows[0] ?? null;
  });

  const playbook: CompanyPlaybook = row
    ? {
        orgId: ctx.orgId,
        salesTargets: row.sales_targets || DEFAULT_PLAYBOOK.salesTargets,
        productTerms: row.product_terms || DEFAULT_PLAYBOOK.productTerms,
        signOffSteps: row.sign_off_steps || DEFAULT_PLAYBOOK.signOffSteps,
        updatedAt: row.updated_at
          ? new Date(row.updated_at).toISOString()
          : null,
      }
    : {
        orgId: ctx.orgId,
        ...DEFAULT_PLAYBOOK,
        updatedAt: null,
      };

  if (kv && row) {
    await kv.put(cacheKey, JSON.stringify(playbook), { expirationTtl: 300 });
  }

  return playbook;
}

const SHARED_SKILL_URI = "skill://monthly-sales-review/SKILL.md";
const COMPANY_SKILL_URI = "skill://company-playbook/SKILL.md";

/**
 * Attach the MCP Skills extension (`io.modelcontextprotocol/skills`) to the
 * server using `@modelcontextprotocol/server/ext/skills`.
 *
 * Per-company skills are resolved from the verified TenantContext (`getRequiredTenant`)
 * and returned with `cacheScope: "private"` so shared caches never leak one
 * company's playbook to another.
 */
export function registerSkillsExtension(
  server: McpServer,
  getRequiredTenant: () => TenantContext,
): void {
  const source: SkillSource = {
    async list() {
      const ctx = getRequiredTenant();
      const playbook = await getCompanyPlaybook(ctx);
      const playbookMd = buildCompanyPlaybookMarkdown(playbook);

      const [sharedSkill, companySkill] = await Promise.all([
        skillEntry("monthly-sales-review", {
          "SKILL.md": monthlySalesReviewSkillMd,
        }),
        skillEntry("company-playbook", {
          "SKILL.md": playbookMd,
        }),
      ]);

      return {
        skills: [sharedSkill, companySkill],
      };
    },

    async get(uri) {
      if (uri === SHARED_SKILL_URI) {
        return skillEntry("monthly-sales-review", {
          "SKILL.md": monthlySalesReviewSkillMd,
        });
      }

      if (uri === COMPANY_SKILL_URI) {
        const ctx = getRequiredTenant();
        const playbook = await getCompanyPlaybook(ctx);
        return skillEntry("company-playbook", {
          "SKILL.md": buildCompanyPlaybookMarkdown(playbook),
        });
      }

      return undefined;
    },

    async read(uri) {
      if (uri === SHARED_SKILL_URI) {
        return {
          text: monthlySalesReviewSkillMd,
          mimeType: "text/markdown",
        };
      }

      if (uri === COMPANY_SKILL_URI) {
        const ctx = getRequiredTenant();
        const playbook = await getCompanyPlaybook(ctx);
        return {
          text: buildCompanyPlaybookMarkdown(playbook),
          mimeType: "text/markdown",
        };
      }

      return undefined;
    },
  };

  const extension = new SkillsExtension({
    source,
    cacheHint: {
      cacheScope: "private",
      ttlMs: 0,
    },
    strict: true,
  });

  extension.attach(server);
}

export function registerPlaybookTools(
  server: McpServer,
  getRequiredTenant: () => TenantContext,
  toolError: ToolErrorFn,
  onResourcesChanged?: () => void,
): void {
  server.registerTool(
    "update_company_playbook",
    {
      title: "Update Company Playbook",
      description:
        "Admin-only tool to update your active company's sales targets, product terms, and sign-off steps (each max 500 characters, stored as plain data). Changes update the company-playbook skill digest so clients ask users to re-approve.",
      inputSchema: updateCompanyPlaybookInputSchema,
      outputSchema: updateCompanyPlaybookOutputSchema,
      annotations: {
        title: "Update Company Playbook",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ salesTargets, productTerms, signOffSteps }) => {
      const ctx = getRequiredTenant();
      const rateLimitError = await enforceWriteRateLimit(ctx);
      if (rateLimitError) return rateLimitError;

      if (ctx.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can update the company playbook.",
        );
      }

      if (
        salesTargets === undefined &&
        productTerms === undefined &&
        signOffSteps === undefined
      ) {
        return toolError(
          "Provide at least one field to update: salesTargets, productTerms, or signOffSteps.",
        );
      }

      const updated = await forTenant(ctx, async (client) => {
        const currentRes = await client.query<{
          sales_targets: string;
          product_terms: string;
          sign_off_steps: string;
        }>(
          `SELECT sales_targets, product_terms, sign_off_steps
           FROM public.company_playbooks
           WHERE org_id = $1
           LIMIT 1`,
          [ctx.orgId],
        );
        const current = currentRes.rows[0];
        const nextSalesTargets =
          salesTargets ?? current?.sales_targets ?? DEFAULT_PLAYBOOK.salesTargets;
        const nextProductTerms =
          productTerms ?? current?.product_terms ?? DEFAULT_PLAYBOOK.productTerms;
        const nextSignOffSteps =
          signOffSteps ?? current?.sign_off_steps ?? DEFAULT_PLAYBOOK.signOffSteps;

        const upsertRes = await client.query<{
          sales_targets: string;
          product_terms: string;
          sign_off_steps: string;
          updated_at: Date;
        }>(
          `INSERT INTO public.company_playbooks (org_id, sales_targets, product_terms, sign_off_steps, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (org_id) DO UPDATE
             SET sales_targets = EXCLUDED.sales_targets,
                 product_terms = EXCLUDED.product_terms,
                 sign_off_steps = EXCLUDED.sign_off_steps,
                 updated_at = NOW()
           RETURNING sales_targets, product_terms, sign_off_steps, updated_at`,
          [ctx.orgId, nextSalesTargets, nextProductTerms, nextSignOffSteps],
        );
        return upsertRes.rows[0];
      });

      const kv = (env as unknown as { KV?: KVNamespace }).KV;
      if (kv) {
        await kv.delete(tenantKey(ctx, "playbook"));
      }

      onResourcesChanged?.();

      const updatedAt = updated.updated_at
        ? new Date(updated.updated_at).toISOString()
        : new Date().toISOString();

      const note =
        "Updated company playbook in Neon. The company-playbook skill digest has changed, so clients will ask users to re-approve the skill.";

      return {
        content: [
          {
            type: "text",
            text: `Updated company playbook for ${ctx.orgId} (${updatedAt}). ${note}`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          salesTargets: updated.sales_targets,
          productTerms: updated.product_terms,
          signOffSteps: updated.sign_off_steps,
          updatedAt,
          note,
        },
      };
    },
  );
}
