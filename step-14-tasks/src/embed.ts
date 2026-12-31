export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_POLICY_THRESHOLD = 0.58;
export const DETERMINISTIC_TEST_THRESHOLD = 0.14;

export interface PolicyPassageInput {
  line: number;
  content: string;
}

/**
 * Split a policy document into one passage per non-empty line/rule,
 * preserving the 1-based line number for exact citations.
 */
export function splitPolicyPassages(content: string): PolicyPassageInput[] {
  const lines = content.split(/\r?\n/);
  const passages: PolicyPassageInput[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    passages.push({
      line: i + 1,
      content: trimmed,
    });
  }

  return passages;
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic, network-free 1,024-dimensional unit vector embedder for unit tests and CI.
 * Uses signed feature hashing over normalized words and character 4-grams so
 * lexically related texts score higher than unrelated off-topic queries.
 */
export function deterministicEmbed(text: string): number[] {
  const vec = new Float64Array(EMBEDDING_DIMENSIONS);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9%\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const tokens = normalized.split(" ").filter(Boolean);
  for (const token of tokens) {
    // Whole word features get higher weight than subword n-grams.
    const idx1 = fnv1a32(`w:${token}`, 0x811c9dc5) % EMBEDDING_DIMENSIONS;
    const sign1 = (fnv1a32(`s:${token}`, 0x9e3779b1) & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * 2.0;

    // Prefix stem (first 4 chars) helps match "discount"/"discounts", "return"/"returns".
    if (token.length >= 4) {
      const stem = token.slice(0, 4);
      const idxStem = fnv1a32(`p:${stem}`, 0x811c9dc5) % EMBEDDING_DIMENSIONS;
      const signStem = (fnv1a32(`ps:${stem}`, 0x9e3779b1) & 1) === 0 ? 1 : -1;
      vec[idxStem] += signStem * 1.5;
    }

    // Character 3-grams for partial matches.
    for (let i = 0; i <= token.length - 3; i++) {
      const gram = token.slice(i, i + 3);
      const idxG = fnv1a32(`g:${gram}`, 0x811c9dc5) % EMBEDDING_DIMENSIONS;
      const signG = (fnv1a32(`gs:${gram}`, 0x9e3779b1) & 1) === 0 ? 1 : -1;
      vec[idxG] += signG * 0.5;
    }
  }

  let normSq = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    normSq += vec[i]! * vec[i]!;
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }

  const out = new Array<number>(EMBEDDING_DIMENSIONS);
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    out[i] = vec[i]! / norm;
  }
  return out;
}

export function assertValidEmbeddings(
  vectors: unknown,
  expectedCount: number,
): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(
      `Embedding model returned ${Array.isArray(vectors) ? vectors.length : "non-array"} vectors; expected ${expectedCount}.`,
    );
  }

  return vectors.map((vec, idx) => {
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS) {
      const actualLen = Array.isArray(vec) ? vec.length : typeof vec;
      throw new Error(
        `Embedding vector at index ${idx} has dimension ${actualLen}; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    for (let d = 0; d < vec.length; d++) {
      if (typeof vec[d] !== "number" || !Number.isFinite(vec[d])) {
        throw new Error(
          `Embedding vector at index ${idx} contains non-finite value at position ${d}.`,
        );
      }
    }
    return vec as number[];
  });
}

export function formatVector(vec: number[]): string {
  if (vec.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Cannot format vector of length ${vec.length}; expected ${EMBEDDING_DIMENSIONS}.`,
    );
  }
  return `[${vec.join(",")}]`;
}

export interface EmbedOptions {
  ai?: Ai;
  testEmbedder?: string;
}

/**
 * Embed one or more texts using @cf/baai/bge-m3 (1,024 dimensions),
 * or the deterministic test embedder when TEST_EMBEDDER=deterministic.
 */
export async function embed(
  texts: string[],
  options: EmbedOptions = {},
): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const testMode =
    options.testEmbedder ??
    (typeof process !== "undefined" ? process.env.TEST_EMBEDDER : undefined);

  if (testMode === "deterministic") {
    return assertValidEmbeddings(
      texts.map((t) => deterministicEmbed(t)),
      texts.length,
    );
  }

  if (!options.ai) {
    throw new Error(
      "Workers AI binding (env.AI) is required to embed text when TEST_EMBEDDER is not 'deterministic'.",
    );
  }

  const response = (await options.ai.run(EMBEDDING_MODEL, {
    text: texts,
  })) as { data?: unknown };

  return assertValidEmbeddings(response?.data, texts.length);
}

/**
 * Call Cloudflare Workers AI REST API from local CLI scripts (embed, eval:retrieval).
 * Uses WORKERS_AI_API_TOKEN rather than CLOUDFLARE_API_TOKEN so `cf` CLI auth stays separate.
 */
export async function embedViaWorkersAiRest(
  texts: string[],
  accountId: string,
  apiToken: string,
): Promise<number[][]> {
  if (texts.length === 0) return [];

  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `Workers AI REST API error (${res.status} ${res.statusText}): ${body}`,
    );
  }

  const json = (await res.json()) as {
    success?: boolean;
    result?: { data?: unknown };
    errors?: Array<{ message?: string }>;
  };

  if (!json.success) {
    throw new Error(
      `Workers AI REST API returned failure: ${JSON.stringify(json.errors ?? json)}`,
    );
  }

  return assertValidEmbeddings(json.result?.data, texts.length);
}
