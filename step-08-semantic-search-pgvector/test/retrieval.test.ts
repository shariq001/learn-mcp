/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, getConnectionString } from "../src/db";
import {
  assertValidEmbeddings,
  deterministicEmbed,
  EMBEDDING_DIMENSIONS,
  embed,
  formatVector,
  splitPolicyPassages,
} from "../src/embed";

const BASE_URL = "http://localhost:8787";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function pkcePair() {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const codeVerifier = toBase64Url(verifierBytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = toBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

function extractCookies(headers: Headers): string {
  const cookies = headers.getSetCookie?.() ?? [];
  if (cookies.length > 0) {
    return cookies.map((c) => c.split(";")[0]).join("; ");
  }
  const single = headers.get("set-cookie");
  if (!single) return "";
  const match = /([^=;\s]+=[^;]+)/.exec(single);
  return match ? match[1] : "";
}

async function signUpAndGetToken(options: {
  name: string;
  email: string;
  password: string;
}): Promise<{ accessToken: string; userId: string; orgId: string }> {
  const redirectUri = "http://127.0.0.1:9999/callback";
  const registerRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `Retrieval Test Client (${options.email})`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registerRes.status).toBe(201);
  const registered = (await registerRes.json()) as { client_id: string };

  const signUpRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  expect(signUpRes.status).toBe(200);
  const cookie = extractCookies(signUpRes.headers);
  const signUpBody = (await signUpRes.json()) as { user: { id: string } };
  const userId = signUpBody.user.id;

  const memberRow = await env.DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  expect(memberRow?.organizationId).toBeTruthy();
  const orgId = memberRow!.organizationId;

  const { codeVerifier, codeChallenge } = await pkcePair();
  const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", registered.client_id);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", crypto.randomUUID());
  authUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

  const authRes = await SELF.fetch(authUrl.toString(), {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  const selectCompanyUrl = new URL(authRes.headers.get("location")!, BASE_URL);
  let combinedCookie = [cookie, extractCookies(authRes.headers)]
    .filter(Boolean)
    .join("; ");

  const setActiveRes = await SELF.fetch(
    `${BASE_URL}/api/auth/organization/set-active`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Cookie: combinedCookie,
      },
      body: JSON.stringify({ organizationId: orgId }),
    },
  );
  expect(setActiveRes.status).toBe(200);
  combinedCookie = [combinedCookie, extractCookies(setActiveRes.headers)]
    .filter(Boolean)
    .join("; ");

  let consentQuery = selectCompanyUrl.search.slice(1);
  if (selectCompanyUrl.pathname === "/select-company") {
    const continueRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/continue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Cookie: combinedCookie,
      },
      body: JSON.stringify({
        postLogin: true,
        oauth_query: selectCompanyUrl.search.slice(1),
      }),
    });
    expect(continueRes.status).toBe(200);
    const continueBody = (await continueRes.json()) as { url?: string; redirect?: string };
    combinedCookie = [combinedCookie, extractCookies(continueRes.headers)]
      .filter(Boolean)
      .join("; ");
    const consentUrl = new URL(continueBody.url ?? continueBody.redirect ?? "", BASE_URL);
    consentQuery = consentUrl.search.slice(1);
  }

  const consentRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Cookie: combinedCookie,
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: consentQuery,
    }),
  });
  expect(consentRes.status).toBe(200);
  const consentBody = (await consentRes.json()) as { url: string };
  const code = new URL(consentBody.url).searchParams.get("code")!;

  const tokenRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: registered.client_id,
      code_verifier: codeVerifier,
      resource: `${BASE_URL}/mcp`,
    }).toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokenBody = (await tokenRes.json()) as { access_token: string };

  return { accessToken: tokenBody.access_token, userId, orgId };
}

async function callMcp(
  accessToken: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const res = await SELF.fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
  const text = await res.text();
  const dataLine = text.split(/\r?\n/).find((l) => l.startsWith("data: "));
  const json = dataLine ? JSON.parse(dataLine.slice(6)) : JSON.parse(text);
  return { status: res.status, json };
}

describe("Step 08: Embeddings, pgvector retrieval, and tenant isolation", () => {
  beforeAll(async () => {
    const migrations = (
      env as unknown as { TEST_MIGRATIONS: D1Migration[] }
    ).TEST_MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
  });

  it("deterministicEmbed produces 1,024-dimensional unit vectors", () => {
    const vec = deterministicEmbed("15% wholesale discount policy");
    expect(vec).toHaveLength(EMBEDDING_DIMENSIONS);
    const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it("embed fails loudly when model returns wrong dimensions", async () => {
    const badAi = {
      run: async () => ({ data: [new Array(768).fill(0.1)] }),
    } as unknown as Ai;

    await expect(
      embed(["hello"], { ai: badAi, testEmbedder: "" }),
    ).rejects.toThrow("expected 1024");
  });

  it("assertValidEmbeddings rejects non-finite numbers and length mismatches", () => {
    expect(() => assertValidEmbeddings([[1, 2, 3]], 1)).toThrow("expected 1024");
    const badVec = new Array(EMBEDDING_DIMENSIONS).fill(0);
    badVec[5] = Number.NaN;
    expect(() => assertValidEmbeddings([badVec], 1)).toThrow("non-finite");
  });

  it("splitPolicyPassages splits rules with 1-based line numbers", () => {
    const passages = splitPolicyPassages("1. First rule.\n\n2. Second rule.\n");
    expect(passages).toEqual([
      { line: 1, content: "1. First rule." },
      { line: 3, content: "2. Second rule." },
    ]);
  });

  it("tools/list includes search_sales_policy, find_products, and add_policy_document without org_id inputs", async () => {
    const owner = await signUpAndGetToken({
      name: "Policy Owner",
      email: `policy-owner-${crypto.randomUUID()}@example.com`,
      password: "StrongPassword123!",
    });

    const { status, json } = await callMcp(owner.accessToken, "tools/list");
    expect(status, `tools/list failed: ${JSON.stringify(json)}`).toBe(200);
    const tools = json.result.tools as Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;

    const names = tools.map((t) => t.name);
    expect(names).toContain("search_sales_policy");
    expect(names).toContain("find_products");
    expect(names).toContain("add_policy_document");

    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      expect(props).not.toContain("org_id");
      expect(props).not.toContain("orgId");
      expect(props).not.toContain("user_id");
      expect(props).not.toContain("userId");
    }
  });

  it("add_policy_document returns 403 for non-admin members", async () => {
    const owner = await signUpAndGetToken({
      name: "Admin User",
      email: `admin-doc-${crypto.randomUUID()}@example.com`,
      password: "StrongPassword123!",
    });
    const member = await signUpAndGetToken({
      name: "Member User",
      email: `member-doc-${crypto.randomUUID()}@example.com`,
      password: "StrongPassword123!",
    });

    // Demote member in their active org so live D1 role check returns 403 on add_policy_document.
    await env.DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?",
    )
      .bind(member.orgId, member.userId)
      .run();

    const { status, json } = await callMcp(member.accessToken, "tools/call", {
      name: "add_policy_document",
      arguments: {
        documentId: "test.md",
        title: "Test Policy",
        content: "1. Members cannot add policies.",
      },
    });
    expect(status, `add_policy_document failed: ${JSON.stringify(json)}`).toBe(200);
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0].text).toContain("403");
  });

  it("cross-tenant RLS isolates policy_passages between companies when Postgres is configured", async () => {
    const envMap = env as unknown as Record<string, unknown>;
    const hyperdrive = envMap.HYPERDRIVE as { connectionString?: string } | undefined;
    const conn =
      hyperdrive?.connectionString ??
      (envMap.DATABASE_URL as string | undefined) ??
      "";
    if (!conn || conn.includes("ep-example.region.aws.neon.tech")) {
      return;
    }

    const companyA = { orgId: `test-a-${crypto.randomUUID()}` };
    const companyB = { orgId: `test-b-${crypto.randomUUID()}` };
    const secretRule = "Secret Company B 99% executive clearance rule.";
    const vec = formatVector(deterministicEmbed(secretRule));

    await forTenant(companyB, async (client) => {
      await client.query(
        `INSERT INTO public.policy_documents (org_id, document_id, title)
         VALUES ($1, 'secret.md', 'Secret Policy')
         ON CONFLICT (org_id, document_id) DO NOTHING`,
        [companyB.orgId],
      );
      await client.query(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, 'secret.md', 1, $2, $3::vector)
         ON CONFLICT (org_id, document_id, line) DO UPDATE SET content = EXCLUDED.content`,
        [companyB.orgId, secretRule, vec],
      );
    });

    const rowsSeenByA = await forTenant(companyA, async (client) => {
      await client.query("SET LOCAL ROLE mcp_connector");
      const res = await client.query<{ org_id: string; content: string }>(
        `SELECT org_id, content FROM public.policy_passages ORDER BY embedding <=> $1::vector ASC LIMIT 5`,
        [vec],
      );
      return res.rows;
    });

    expect(rowsSeenByA.some((r) => r.org_id === companyB.orgId)).toBe(false);
  }, 30_000);
});
