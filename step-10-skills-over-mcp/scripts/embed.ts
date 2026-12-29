import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import {
  embedViaWorkersAiRest,
  deterministicEmbed,
  formatVector,
  splitPolicyPassages,
} from "../src/embed.ts";
import { COMPANY_POLICIES } from "../src/policies-seed.ts";

function loadEnvVars(): Record<string, string> {
  const vars: Record<string, string> = {};
  const devVarsPath = resolve(process.cwd(), ".dev.vars");

  if (existsSync(devVarsPath)) {
    const raw = readFileSync(devVarsPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let value = trimmed.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value) {
        vars[key] = value;
      }
    }
  }

  for (const [key, value] of Object.entries(process.env)) {
    if (value) {
      vars[key] = value;
    }
  }

  return vars;
}

function collectDatabaseUrls(vars: Record<string, string>): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (u: string | undefined) => {
    const trimmed = u?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    urls.push(trimmed);
  };

  add(vars.DATABASE_URL);
  for (const [key, val] of Object.entries(vars)) {
    if (key.startsWith("DATABASE_URL_")) add(val);
  }
  return urls;
}

async function embedTexts(
  texts: string[],
  vars: Record<string, string>,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (vars.TEST_EMBEDDER === "deterministic") {
    return texts.map((t) => deterministicEmbed(t));
  }

  const accountId = vars.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = vars.WORKERS_AI_API_TOKEN?.trim();
  if (!accountId || !token || token.startsWith("replace-with-")) {
    throw new Error(
      "CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set in .dev.vars or environment (do not use CLOUDFLARE_API_TOKEN).",
    );
  }
  return embedViaWorkersAiRest(texts, accountId, token);
}

async function seedPoliciesAndProducts(
  connectionString: string,
  vars: Record<string, string>,
): Promise<void> {
  const client = new Client({ connectionString });
  client.on("error", (err: Error) => {
    console.error("Postgres embed client error:", err);
  });

  await client.connect();
  try {
    for (const company of COMPANY_POLICIES) {
      await client.query("BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          company.orgId,
        ]);

        for (const doc of company.documents) {
          const passages = splitPolicyPassages(doc.content);
          const vectors = await embedTexts(
            passages.map((p) => p.content),
            vars,
          );

          await client.query(
            `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
             VALUES ($1, $2, $3, now())
             ON CONFLICT (org_id, document_id)
             DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
            [company.orgId, doc.documentId, doc.title],
          );

          await client.query(
            `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
            [company.orgId, doc.documentId],
          );

          for (let i = 0; i < passages.length; i++) {
            const p = passages[i]!;
            const vecStr = formatVector(vectors[i]!);
            await client.query(
              `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
               VALUES ($1, $2, $3, $4, $5::vector)`,
              [company.orgId, doc.documentId, p.line, p.content, vecStr],
            );
          }
          console.log(
            `[${company.orgId}] Embedded ${passages.length} passages for ${doc.documentId}`,
          );
        }

        // Embed product descriptions for this org if present.
        const prodRows = await client.query<{
          product_id: string;
          name: string;
          description: string;
        }>(
          `SELECT product_id, name, description
           FROM public.products
           WHERE org_id = $1 AND description IS NOT NULL`,
          [company.orgId],
        );

        if (prodRows.rows.length > 0) {
          const prodVectors = await embedTexts(
            prodRows.rows.map((r) => `${r.name}: ${r.description}`),
            vars,
          );
          for (let i = 0; i < prodRows.rows.length; i++) {
            const row = prodRows.rows[i]!;
            const vecStr = formatVector(prodVectors[i]!);
            await client.query(
              `UPDATE public.products
               SET description_embedding = $1::vector
               WHERE org_id = $2 AND product_id = $3`,
              [vecStr, company.orgId, row.product_id],
            );
          }
          console.log(
            `[${company.orgId}] Embedded ${prodRows.rows.length} product descriptions`,
          );
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const vars = loadEnvVars();
  const urls = collectDatabaseUrls(vars);
  if (urls.length === 0) {
    throw new Error("DATABASE_URL is not set in .dev.vars or environment.");
  }

  for (const url of urls) {
    await seedPoliciesAndProducts(url, vars);
  }
  console.log("Embedding load complete.");
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("Embedding script failed:", err);
    process.exitCode = 1;
  });
}
