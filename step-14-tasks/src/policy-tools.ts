import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { enforceWriteRateLimit } from "./user-state";
import {
  DEFAULT_POLICY_THRESHOLD,
  DETERMINISTIC_TEST_THRESHOLD,
  embed,
  formatVector,
  splitPolicyPassages,
} from "./embed";
import type { TenantContext } from "./tenant";

export { DEFAULT_POLICY_THRESHOLD, DETERMINISTIC_TEST_THRESHOLD };
export const MAX_POLICY_PASSAGES = 200;

export interface PolicyPassageMatch {
  document: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
}

export interface ProductMatch {
  productId: string;
  name: string;
  category: string;
  catalogPrice: string;
  description: string;
  similarity: number;
}

const searchSalesPolicyInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Query must be at least 2 characters.")
    .max(500, "Query cannot exceed 500 characters.")
    .describe(
      "Natural-language question about sales discounts, returns, refunds, or credit terms.",
    ),
});

const policyPassageOutputSchema = z.object({
  document: z.string(),
  title: z.string(),
  line: z.number().int(),
  content: z.string(),
  similarity: z.number(),
});

const searchSalesPolicyOutputSchema = z.object({
  abstained: z.boolean(),
  threshold: z.number(),
  message: z.string(),
  passages: z.array(policyPassageOutputSchema),
});

const findProductsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Query must be at least 2 characters.")
    .max(300, "Query cannot exceed 300 characters.")
    .describe(
      "Natural-language description of what the customer is looking for (e.g. 'something for keeping dairy cold').",
    ),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(20, "Limit cannot exceed 20 products.")
    .default(5)
    .describe("Maximum number of matching products to return (1–20). Defaults to 5."),
});

const productMatchSchema = z.object({
  productId: z.string(),
  name: z.string(),
  category: z.string(),
  catalogPrice: z.string(),
  description: z.string(),
  similarity: z.number(),
});

const findProductsOutputSchema = z.object({
  products: z.array(productMatchSchema),
  count: z.number().int(),
});

const addPolicyDocumentInputSchema = z.object({
  documentId: z
    .string()
    .trim()
    .min(1, "Document ID is required.")
    .max(100, "Document ID cannot exceed 100 characters.")
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "Document ID may only contain letters, numbers, dots, underscores, and hyphens.",
    )
    .describe("Stable filename/identifier for the policy document, e.g. 'discounts.md'."),
  title: z
    .string()
    .trim()
    .min(1, "Document title is required.")
    .max(200, "Document title cannot exceed 200 characters.")
    .describe("Human-readable title of the policy document."),
  content: z
    .string()
    .trim()
    .min(1, "Document content cannot be empty.")
    .max(20000, "Document content exceeds the 20,000-character limit.")
    .describe(
      "Policy text with one rule per line. Replacing an existing documentId updates all of its passages atomically.",
    ),
});

const addPolicyDocumentOutputSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  passagesStored: z.number().int(),
});

export function getPolicyThreshold(
  workerEnv: Record<string, unknown> = env as unknown as Record<string, unknown>,
): number {
  const configured = workerEnv.POLICY_SIMILARITY_THRESHOLD;
  if (typeof configured === "string" && configured.trim()) {
    const parsed = Number(configured);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) {
      return parsed;
    }
  }
  const testMode =
    (workerEnv.TEST_EMBEDDER as string | undefined) ??
    (typeof process !== "undefined" ? process.env.TEST_EMBEDDER : undefined);
  return testMode === "deterministic"
    ? DETERMINISTIC_TEST_THRESHOLD
    : DEFAULT_POLICY_THRESHOLD;
}

function getEmbedOptions(
  workerEnv: Record<string, unknown> = env as unknown as Record<string, unknown>,
) {
  return {
    ai: workerEnv.AI as Ai | undefined,
    testEmbedder: workerEnv.TEST_EMBEDDER as string | undefined,
  };
}

export function registerPolicyTools(
  server: McpServer,
  getCaller: () => TenantContext,
  toolError: (message: string) => {
    isError: true;
    content: Array<{ type: "text"; text: string }>;
  },
): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search the signed-in company's sales policy documents by meaning. Always cite the document and line number (e.g. [discounts.md:1]) for every rule you use. If abstained is true, tell the user plainly that the company's policies do not cover the question.",
      inputSchema: searchSalesPolicyInputSchema,
      outputSchema: searchSalesPolicyOutputSchema,
      annotations: {
        title: "Search Sales Policy",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query }) => {
      const caller = getCaller();
      const threshold = getPolicyThreshold();

      try {
        const [queryVec] = await embed([query], getEmbedOptions());
        const vecStr = formatVector(queryVec!);

        const rows = await forTenant(caller, async (client) => {
          const result = await client.query<{
            document: string;
            title: string;
            line: number;
            content: string;
            similarity: number;
          }>(
            `SELECT
               p.document_id AS document,
               d.title AS title,
               p.line AS line,
               p.content AS content,
               ROUND((1 - (p.embedding <=> $1::vector))::numeric, 4)::float8 AS similarity
             FROM public.policy_passages p
             JOIN public.policy_documents d
               ON d.org_id = p.org_id AND d.document_id = p.document_id
             WHERE p.org_id = $2
             ORDER BY p.embedding <=> $1::vector ASC
             LIMIT 3;`,
            [vecStr, caller.orgId],
          );
          return result.rows;
        });

        const topSimilarity = rows[0]?.similarity ?? 0;
        if (rows.length === 0 || topSimilarity < threshold) {
          const message =
            "The company's policies do not cover this question. Tell the user plainly that the policies don't cover it and do not guess or invent a rule.";
          return {
            content: [{ type: "text" as const, text: message }],
            structuredContent: {
              abstained: true,
              threshold,
              message,
              passages: [],
            },
          };
        }

        const qualified = rows.filter((r) => r.similarity >= threshold);
        const lines = qualified.map(
          (r) => `[${r.document}:${r.line}] (similarity ${r.similarity}): ${r.content}`,
        );
        const message =
          "Cite the matching document and line number for every policy rule you use in your answer.";

        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          structuredContent: {
            abstained: false,
            threshold,
            message,
            passages: qualified,
          },
        };
      } catch (err) {
        console.error("search_sales_policy failed:", err);
        return toolError(
          "Unable to search sales policies right now. Please try again.",
        );
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products by Meaning",
      description:
        "Find products in the signed-in company's catalog by semantic meaning of their descriptions. Cite the product name and ID for products you recommend.",
      inputSchema: findProductsInputSchema,
      outputSchema: findProductsOutputSchema,
      annotations: {
        title: "Find Products by Meaning",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query, limit }) => {
      const caller = getCaller();

      try {
        const [queryVec] = await embed([query], getEmbedOptions());
        const vecStr = formatVector(queryVec!);

        const products = await forTenant(caller, async (client) => {
          const result = await client.query<{
            product_id: string;
            name: string;
            category: string;
            catalog_price: string;
            description: string;
            similarity: number;
          }>(
            `SELECT
               p.product_id,
               p.name,
               c.name AS category,
               p.catalog_price::text AS catalog_price,
               COALESCE(p.description, '') AS description,
               ROUND((1 - (p.description_embedding <=> $1::vector))::numeric, 4)::float8 AS similarity
             FROM public.products p
             JOIN public.categories c
               ON c.org_id = p.org_id AND c.category_id = p.category_id
             WHERE p.org_id = $2
               AND p.description_embedding IS NOT NULL
             ORDER BY p.description_embedding <=> $1::vector ASC
             LIMIT $3;`,
            [vecStr, caller.orgId, limit],
          );

          return result.rows.map((r) => ({
            productId: r.product_id,
            name: r.name,
            category: r.category,
            catalogPrice: r.catalog_price,
            description: r.description,
            similarity: r.similarity,
          }));
        });

        const summary =
          products.length === 0
            ? "No embedded products found for your company."
            : products
                .map(
                  (p) =>
                    `- ${p.name} (${p.productId}, ${p.category}, $${p.catalogPrice}, similarity ${p.similarity}): ${p.description}`,
                )
                .join("\n");

        return {
          content: [{ type: "text" as const, text: summary }],
          structuredContent: {
            products,
            count: products.length,
          },
        };
      } catch (err) {
        console.error("find_products failed:", err);
        return toolError(
          "Unable to search products right now. Please try again.",
        );
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add Policy Document",
      description:
        "Admin-only tool to add or replace a company sales policy document. Splits the document into one passage per line, embeds each rule, and stores it atomically for the signed-in company.",
      inputSchema: addPolicyDocumentInputSchema,
      outputSchema: addPolicyDocumentOutputSchema,
      annotations: {
        title: "Add Policy Document",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ documentId, title, content }) => {
      const caller = getCaller();
      const rateLimitError = await enforceWriteRateLimit(caller);
      if (rateLimitError) return rateLimitError;

      if (caller.role !== "admin") {
        return toolError(
          "Forbidden (403): only company admins can add or replace policy documents.",
        );
      }

      const passages = splitPolicyPassages(content);
      if (passages.length === 0) {
        return toolError(
          "Validation error: policy document must contain at least one non-empty rule line.",
        );
      }
      if (passages.length > MAX_POLICY_PASSAGES) {
        return toolError(
          `Validation error: policy document has ${passages.length} passages, exceeding the maximum of ${MAX_POLICY_PASSAGES} passages per document.`,
        );
      }

      try {
        const vectors = await embed(
          passages.map((p) => p.content),
          getEmbedOptions(),
        );

        await forTenant(caller, async (client) => {
          await client.query(
            `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (org_id, document_id)
             DO UPDATE SET title = EXCLUDED.title, updated_at = now();`,
            [caller.orgId, documentId, title],
          );

          await client.query(
            `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2;`,
            [caller.orgId, documentId],
          );

          for (let i = 0; i < passages.length; i++) {
            const p = passages[i]!;
            const vecStr = formatVector(vectors[i]!);
            await client.query(
              `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
               VALUES ($1, $2, $3, $4, $5::vector);`,
              [caller.orgId, documentId, p.line, p.content, vecStr],
            );
          }
        });

        return {
          content: [
            {
              type: "text" as const,
              text: `Stored policy document "${title}" (${documentId}) with ${passages.length} passage(s).`,
            },
          ],
          structuredContent: {
            documentId,
            title,
            passagesStored: passages.length,
          },
        };
      } catch (err) {
        console.error("add_policy_document failed:", err);
        return toolError(
          "Unable to store policy document right now. Please try again.",
        );
      }
    },
  );
}
