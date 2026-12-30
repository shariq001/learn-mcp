import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import {
  DEFAULT_POLICY_THRESHOLD,
  DETERMINISTIC_TEST_THRESHOLD,
  deterministicEmbed,
  embedViaWorkersAiRest,
  formatVector,
  splitPolicyPassages,
} from "../src/embed.ts";
import { COMPANY_POLICIES } from "../src/policies-seed.ts";

interface EvalQuestion {
  id: string;
  orgId: string;
  query: string;
  expected: "abstain" | { document: string; line: number };
}

interface EvalDataset {
  questions: EvalQuestion[];
}

interface RankedPassage {
  document: string;
  line: number;
  content: string;
  similarity: number;
}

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
      if (value) vars[key] = value;
    }
  }

  for (const [key, value] of Object.entries(process.env)) {
    if (value) vars[key] = value;
  }
  return vars;
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function buildInMemoryIndex() {
  const index = new Map<
    string,
    Array<{ document: string; line: number; content: string; vec: number[] }>
  >();

  for (const company of COMPANY_POLICIES) {
    const items: Array<{
      document: string;
      line: number;
      content: string;
      vec: number[];
    }> = [];
    for (const doc of company.documents) {
      for (const p of splitPolicyPassages(doc.content)) {
        items.push({
          document: doc.documentId,
          line: p.line,
          content: p.content,
          vec: deterministicEmbed(p.content),
        });
      }
    }
    index.set(company.orgId, items);
  }
  return index;
}

async function queryDatabase(
  client: Client,
  orgId: string,
  queryVec: number[],
): Promise<RankedPassage[]> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const res = await client.query<{
      document: string;
      line: number;
      content: string;
      similarity: number;
    }>(
      `SELECT
         document_id AS document,
         line,
         content,
         ROUND((1 - (embedding <=> $1::vector))::numeric, 4)::float8 AS similarity
       FROM public.policy_passages
       WHERE org_id = $2
       ORDER BY embedding <=> $1::vector ASC
       LIMIT 3;`,
      [formatVector(queryVec), orgId],
    );
    await client.query("COMMIT");
    return res.rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function main() {
  const vars = loadEnvVars();
  const isDeterministic = vars.TEST_EMBEDDER === "deterministic";
  const threshold = vars.POLICY_SIMILARITY_THRESHOLD
    ? Number(vars.POLICY_SIMILARITY_THRESHOLD)
    : isDeterministic
      ? DETERMINISTIC_TEST_THRESHOLD
      : DEFAULT_POLICY_THRESHOLD;

  const datasetPath = resolve(process.cwd(), "evals/retrieval.json");
  const dataset = JSON.parse(readFileSync(datasetPath, "utf8")) as EvalDataset;

  let client: Client | null = null;
  let memoryIndex: ReturnType<typeof buildInMemoryIndex> | null = null;

  if (isDeterministic) {
    memoryIndex = buildInMemoryIndex();
  } else {
    const dbUrl = vars.DATABASE_URL?.trim();
    const accountId = vars.CLOUDFLARE_ACCOUNT_ID?.trim();
    const token = vars.WORKERS_AI_API_TOKEN?.trim();
    if (!dbUrl || dbUrl.includes("ep-example.region.aws.neon.tech")) {
      throw new Error(
        "DATABASE_URL must point to your step-12 Neon branch (or set TEST_EMBEDDER=deterministic for CI).",
      );
    }
    if (!accountId || !token || token.startsWith("replace-with-")) {
      throw new Error(
        "CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set for real-model eval (or set TEST_EMBEDDER=deterministic).",
      );
    }
    client = new Client({ connectionString: dbUrl });
    await client.connect();
  }

  try {
    let answerableTotal = 0;
    let foundInTop3 = 0;
    let abstainTotal = 0;
    let correctAbstentions = 0;

    const queryVectors = isDeterministic
      ? dataset.questions.map((q) => deterministicEmbed(q.query))
      : await embedViaWorkersAiRest(
          dataset.questions.map((q) => q.query),
          vars.CLOUDFLARE_ACCOUNT_ID!,
          vars.WORKERS_AI_API_TOKEN!,
        );

    for (let i = 0; i < dataset.questions.length; i++) {
      const q = dataset.questions[i]!;
      const qVec = queryVectors[i]!;

      let top3: RankedPassage[];
      if (memoryIndex) {
        const items = memoryIndex.get(q.orgId) ?? [];
        top3 = items
          .map((item) => ({
            document: item.document,
            line: item.line,
            content: item.content,
            similarity: Number(cosineSimilarity(qVec, item.vec).toFixed(4)),
          }))
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, 3);
      } else {
        top3 = await queryDatabase(client!, q.orgId, qVec);
      }

      const topSim = top3[0]?.similarity ?? 0;
      const abstained = top3.length === 0 || topSim < threshold;

      if (q.expected === "abstain") {
        abstainTotal++;
        if (abstained) {
          correctAbstentions++;
          console.log(`[PASS] ${q.id} (${q.orgId}): abstained (topSim=${topSim} < ${threshold})`);
        } else {
          console.error(
            `[FAIL] ${q.id} (${q.orgId}): expected abstain, got ${top3[0]?.document}:${top3[0]?.line} (sim=${topSim})`,
          );
        }
      } else {
        answerableTotal++;
        const expectedDoc = q.expected.document;
        const expectedLine = q.expected.line;
        const hit =
          !abstained &&
          top3.some((p) => p.document === expectedDoc && p.line === expectedLine);
        if (hit) {
          foundInTop3++;
          console.log(
            `[PASS] ${q.id} (${q.orgId}): found ${expectedDoc}:${expectedLine} in top 3 (topSim=${topSim})`,
          );
        } else {
          console.error(
            `[FAIL] ${q.id} (${q.orgId}): expected ${expectedDoc}:${expectedLine}, abstained=${abstained}, top3=${top3.map((p) => `${p.document}:${p.line}(${p.similarity})`).join(", ")}`,
          );
        }
      }
    }

    const hitRate = answerableTotal > 0 ? (foundInTop3 / answerableTotal) * 100 : 0;
    const abstainRate = abstainTotal > 0 ? (correctAbstentions / abstainTotal) * 100 : 0;

    console.log("");
    console.log(`Mode: ${isDeterministic ? "deterministic (CI)" : "Workers AI (@cf/baai/bge-m3) + pgvector"}`);
    console.log(`Threshold: ${threshold}`);
    console.log(`Found in top 3: ${foundInTop3}/${answerableTotal} (${hitRate.toFixed(1)}%)`);
    console.log(`Correct abstentions: ${correctAbstentions}/${abstainTotal} (${abstainRate.toFixed(1)}%)`);

    if (foundInTop3 < answerableTotal || correctAbstentions < abstainTotal) {
      process.exitCode = 1;
    }
  } finally {
    if (client) {
      await client.end();
    }
  }
}

main().catch((err) => {
  console.error("Retrieval eval failed:", err);
  process.exitCode = 1;
});
