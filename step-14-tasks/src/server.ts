import { env } from "cloudflare:workers";
import { getMcpAuthContext } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CompanyRole, TenantContext, TenantTier } from "./tenant";
import { registerCompanyTools } from "./company-tools";
import { registerDraftTools } from "./draft-tools";
import { registerImportTools } from "./import-tools";
import { registerPolicyTools } from "./policy-tools";
import { registerReportTools } from "./report-tools";
import { registerSalesTools } from "./sales-tools";
import { registerPlaybookTools, registerSkillsExtension } from "./skills/index";
import { registerWidgetResources } from "./widgets/index";

interface CompanyMemberRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  joinedAt: string | number;
}

const listCompanyMembersInputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(100, "Limit cannot exceed 100 members per page.")
    .default(50)
    .describe("Maximum number of company members to return (1–100). Defaults to 50."),
  cursor: z
    .string()
    .trim()
    .regex(/^\d+$/, "Cursor must be a valid non-negative pagination offset.")
    .optional()
    .describe("Pagination cursor returned by a previous list_company_members call."),
});

const companyMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});

const listCompanyMembersOutputSchema = z.object({
  organizationId: z.string(),
  organizationName: z.string().nullable(),
  members: z.array(companyMemberSchema),
  count: z.number().int(),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

export interface CreateServerOptions {
  /** Called after resources change so active listeners refresh resource lists. */
  onResourcesChanged?: () => void;
}

function getRequiredTenant(): TenantContext {
  const props = getMcpAuthContext()?.props;
  const userId = typeof props?.userId === "string" ? props.userId : "";
  const orgId = typeof props?.orgId === "string" ? props.orgId : "";
  const role = props?.role as CompanyRole | undefined;
  const tier = (props?.tier === "enterprise" ? "enterprise" : "shared") as TenantTier;
  const dbBinding =
    typeof props?.dbBinding === "string" && props.dbBinding.trim()
      ? props.dbBinding.trim()
      : "HYPERDRIVE";

  if (!userId || !orgId || (role !== "admin" && role !== "member")) {
    throw new Error("Unauthorized: missing verified tenant identity.");
  }

  return { userId, orgId, role, tier, dbBinding };
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

/**
 * Factory called once per incoming request so no server or request state is
 * ever shared across concurrent calls in module scope.
 */
export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer(
    {
      name: "learn-mcp-step-14",
      version: "0.1.0",
    },
    {
      instructions:
        "Stockroom's authenticated sales data server with interactive MCP Apps widgets and Skills over MCP. Every query is scoped to the signed-in user's active company. Load the monthly-sales-review skill for multi-tool sales review workflows and the company-playbook skill for your company's targets, product terms, and sign-off rules.",
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "Admin-only tool to list the members and roles in your active Stockroom company. Returns a 403-style authorization error if the signed-in caller is not a company admin.",
      inputSchema: listCompanyMembersInputSchema,
      outputSchema: listCompanyMembersOutputSchema,
      annotations: {
        title: "List Company Members",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }) => {
      const caller = getRequiredTenant();
      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can list company members. Ask a company admin if you need access.",
        );
      }

      const offset = cursor ? Number.parseInt(cursor, 10) : 0;
      let orgRow: { name: string } | null;
      let results: CompanyMemberRow[] | undefined;

      try {
        orgRow = await env.DB.prepare(
          "SELECT name FROM organization WHERE id = ? LIMIT 1",
        )
          .bind(caller.orgId)
          .first<{ name: string }>();

        const queryResult = await env.DB.prepare(
          `SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
           FROM member m
           INNER JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ?
           ORDER BY m.createdAt ASC, m.userId ASC
           LIMIT ? OFFSET ?`,
        )
          .bind(caller.orgId, limit + 1, offset)
          .all<CompanyMemberRow>();
        results = queryResult.results;
      } catch {
        return toolError(
          "Unable to load company members right now. Please try again.",
        );
      }

      const rows = results ?? [];
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? String(offset + pageRows.length) : null;

      const members = pageRows.map((row) => ({
        userId: row.userId,
        name: row.name,
        email: row.email,
        role: row.role,
        joinedAt: String(row.joinedAt),
      }));

      const orgName = orgRow?.name ?? null;
      const summaryLines =
        members.length === 0
          ? [`No members found for company ${orgName ?? caller.orgId}.`]
          : [
              `Members of ${orgName ?? caller.orgId} (${members.length}):`,
              ...members.map((m) => `- ${m.name} <${m.email}> (${m.role})`),
              ...(hasMore && nextCursor
                ? [`More members available. Pass cursor="${nextCursor}" to load the next page.`]
                : []),
            ];

      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: {
          organizationId: caller.orgId,
          organizationName: orgName,
          members,
          count: members.length,
          nextCursor,
          hasMore,
        },
      };
    },
  );

  registerCompanyTools(server, getRequiredTenant, toolError);
  registerPlaybookTools(
    server,
    getRequiredTenant,
    toolError,
    options.onResourcesChanged,
  );
  registerSalesTools(server, getRequiredTenant, toolError);
  registerDraftTools(server, getRequiredTenant);
  registerImportTools(server, getRequiredTenant);
  registerPolicyTools(server, getRequiredTenant, toolError);
  registerReportTools(server, getRequiredTenant, toolError);
  registerWidgetResources(server);
  registerSkillsExtension(server, getRequiredTenant);

  return server;
}
