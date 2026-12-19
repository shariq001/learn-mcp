/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveCallerContext } from "../src/auth";
import { createCimdFetcher } from "../src/auth-network";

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
      client_name: `Test Client (${options.email})`,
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
  expect(cookie).not.toBe("");

  const signUpBody = (await signUpRes.json()) as { user: { id: string } };
  const userId = signUpBody.user.id;
  const memberRow = await env.DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  expect(memberRow?.organizationId).toBeTruthy();
  const orgId = memberRow!.organizationId;

  const accessToken = await exchangeTokenForSession({
    cookie,
    clientId: registered.client_id,
    redirectUri,
    organizationId: orgId,
  });

  return { accessToken, userId, orgId };
}

async function exchangeTokenForSession(options: {
  cookie: string;
  clientId: string;
  redirectUri: string;
  organizationId?: string;
  resource?: string;
}): Promise<string> {
  const { codeVerifier, codeChallenge } = await pkcePair();
  const state = crypto.randomUUID();
  const targetResource = options.resource ?? `${BASE_URL}/mcp`;
  const authorizeUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", options.clientId);
  authorizeUrl.searchParams.set("redirect_uri", options.redirectUri);
  authorizeUrl.searchParams.set("scope", "openid profile email");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("code_challenge", codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("resource", targetResource);

  const authRes = await SELF.fetch(authorizeUrl.toString(), {
    headers: { Cookie: options.cookie },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  const selectCompanyLocation = authRes.headers.get("location");
  expect(selectCompanyLocation).toBeTruthy();

  const selectCompanyUrl = new URL(selectCompanyLocation!, BASE_URL);
  expect(selectCompanyUrl.pathname).toBe("/select-company");
  let combinedCookie = [options.cookie, extractCookies(authRes.headers)]
    .filter(Boolean)
    .join("; ");

  if (options.organizationId) {
    const setActiveRes = await SELF.fetch(
      `${BASE_URL}/api/auth/organization/set-active`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: combinedCookie,
        },
        body: JSON.stringify({ organizationId: options.organizationId }),
      },
    );
    expect(setActiveRes.status).toBe(200);
    combinedCookie = [combinedCookie, extractCookies(setActiveRes.headers)]
      .filter(Boolean)
      .join("; ");
  }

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
  const continueBody = (await continueRes.json()) as { url: string };
  combinedCookie = [combinedCookie, extractCookies(continueRes.headers)]
    .filter(Boolean)
    .join("; ");

  const consentUrl = new URL(continueBody.url, BASE_URL);
  expect(consentUrl.pathname).toBe("/consent");
  const oauthQuery = consentUrl.search.slice(1);

  const consentRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Cookie: combinedCookie,
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: oauthQuery,
    }),
  });
  expect(consentRes.status).toBe(200);
  const consentBody = (await consentRes.json()) as { url: string };
  const callbackUrl = new URL(consentBody.url);
  const code = callbackUrl.searchParams.get("code");
  expect(code).toBeTruthy();

  const tokenRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      code_verifier: codeVerifier,
      resource: targetResource,
    }).toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokenBody = (await tokenRes.json()) as { access_token: string };
  expect(tokenBody.access_token).toBeTruthy();
  return tokenBody.access_token;
}

async function signEs256Jwt(
  privateKey: CryptoKey,
  kid: string,
  claims: Record<string, unknown>,
): Promise<string> {
  const header = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: "ES256", typ: "JWT", kid })),
  );
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const signingInput = new TextEncoder().encode(`${header}.${payload}`);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    signingInput,
  );
  return `${header}.${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

async function callMcp(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const res = await SELF.fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params,
    }),
  });
  return res;
}

async function parseJsonRpcResult<T = Record<string, unknown>>(
  res: Response,
): Promise<{ result?: T; error?: { code: number; message: string } }> {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const bodyText = await res.text();
    const dataLine = bodyText
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`No data line in SSE response: ${bodyText}`);
    }
    return JSON.parse(dataLine.slice("data: ".length));
  }
  return (await res.json()) as {
    result?: T;
    error?: { code: number; message: string };
  };
}

beforeAll(async () => {
  const testEnv = env as typeof env & { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.DB, testEnv.TEST_MIGRATIONS);
});

describe("MCP OAuth discovery, user isolation, and role checks", () => {
  it("returns 401 with WWW-Authenticate discovery metadata when unauthenticated", async () => {
    const res = await SELF.fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        method: "tools/list",
      }),
    });

    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("resource_metadata=");
    expect(wwwAuth).toContain("/.well-known/oauth-protected-resource/mcp");

    const prmRes = await SELF.fetch(
      `${BASE_URL}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(prm.resource).toBe(`${BASE_URL}/mcp`);
    expect(prm.authorization_servers.length).toBeGreaterThan(0);

    const asRes = await SELF.fetch(
      `${BASE_URL}/.well-known/oauth-authorization-server/api/auth`,
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      client_id_metadata_document_supported?: boolean;
      registration_endpoint?: string;
    };
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.registration_endpoint).toContain("/oauth2/register");
  });

  it("isolates notes per user and company and enforces admin role on list_company_members", async () => {
    const alice = await signUpAndGetToken({
      name: "Alice Admin",
      email: `alice-${crypto.randomUUID()}@stockroom.test`,
      password: "Password123!",
    });

    const bob = await signUpAndGetToken({
      name: "Bob Other",
      email: `bob-${crypto.randomUUID()}@other.test`,
      password: "Password123!",
    });

    // Alice creates a note in her personal company.
    const createRes = await callMcp(alice.accessToken, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Alice Private Pricing",
        content: "15% wholesale discount for Karachi Foods.",
        category: "pricing",
        accountName: "Karachi Foods",
      },
    });
    expect(createRes.status, await createRes.clone().text()).toBe(200);
    const createPayload = await parseJsonRpcResult<{
      isError?: boolean;
      structuredContent?: { note: { id: string } };
    }>(createRes);
    expect(createPayload.result?.isError).not.toBe(true);
    const aliceNoteId = createPayload.result?.structuredContent?.note.id;
    expect(aliceNoteId).toBeTruthy();

    // Bob cannot see, read, delete, or read resource for Alice's note.
    const bobListRes = await callMcp(bob.accessToken, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(bobListRes.status).toBe(200);
    const bobListPayload = await parseJsonRpcResult<{
      structuredContent?: { notes: unknown[]; count: number };
    }>(bobListRes);
    expect(bobListPayload.result?.structuredContent?.count).toBe(0);

    const bobGetRes = await callMcp(bob.accessToken, "tools/call", {
      name: "get_note",
      arguments: { id: aliceNoteId },
    });
    const bobGetPayload = await parseJsonRpcResult<{ isError?: boolean }>(
      bobGetRes,
    );
    expect(bobGetPayload.result?.isError).toBe(true);

    const bobDeleteRes = await callMcp(bob.accessToken, "tools/call", {
      name: "delete_note",
      arguments: { id: aliceNoteId },
    });
    const bobDeletePayload = await parseJsonRpcResult<{ isError?: boolean }>(
      bobDeleteRes,
    );
    expect(bobDeletePayload.result?.isError).toBe(true);

    const bobResourceRes = await callMcp(bob.accessToken, "resources/read", {
      uri: `note://${aliceNoteId}`,
    });
    const bobResourcePayload = await parseJsonRpcResult(bobResourceRes);
    expect(bobResourcePayload.error).toBeDefined();

    // Create Carol as a member in Alice's company to verify same-company user isolation and role check.
    const carolEmail = `carol-${crypto.randomUUID()}@stockroom.test`;
    const carolSignUp = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Carol Member",
        email: carolEmail,
        password: "Password123!",
      }),
    });
    expect(carolSignUp.status).toBe(200);
    const carolCookie = extractCookies(carolSignUp.headers);
    const carolBody = (await carolSignUp.json()) as { user: { id: string } };
    const carolUserId = carolBody.user.id;

    // Move Carol into Alice's company with role 'member'.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(carolUserId),
      env.DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        crypto.randomUUID(),
        alice.orgId,
        carolUserId,
        "member",
        new Date().toISOString(),
      ),
      env.DB.prepare(
        "UPDATE session SET activeOrganizationId = ? WHERE userId = ?",
      ).bind(alice.orgId, carolUserId),
    ]);

    const regCarol = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Carol Client",
        redirect_uris: ["http://127.0.0.1:9999/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    const carolClient = (await regCarol.json()) as { client_id: string };
    const carolToken = await exchangeTokenForSession({
      cookie: carolCookie,
      clientId: carolClient.client_id,
      redirectUri: "http://127.0.0.1:9999/callback",
      organizationId: alice.orgId,
    });

    // Carol cannot list, read, delete, or read resource for Alice's note even inside the same company.
    const carolListRes = await callMcp(carolToken, "tools/call", {
      name: "list_notes",
      arguments: { orgId: alice.orgId, userId: alice.userId },
    });
    const carolListPayload = await parseJsonRpcResult<{
      structuredContent?: { count: number };
    }>(carolListRes);
    expect(carolListPayload.result?.structuredContent?.count).toBe(0);

    const carolGetRes = await callMcp(carolToken, "tools/call", {
      name: "get_note",
      arguments: { id: aliceNoteId, userId: alice.userId },
    });
    const carolGetPayload = await parseJsonRpcResult<{ isError?: boolean }>(
      carolGetRes,
    );
    expect(carolGetPayload.result?.isError).toBe(true);

    const carolDeleteRes = await callMcp(carolToken, "tools/call", {
      name: "delete_note",
      arguments: { id: aliceNoteId },
    });
    const carolDeletePayload = await parseJsonRpcResult<{ isError?: boolean }>(
      carolDeleteRes,
    );
    expect(carolDeletePayload.result?.isError).toBe(true);

    const carolResourceRes = await callMcp(carolToken, "resources/read", {
      uri: `note://${aliceNoteId}`,
    });
    const carolResourcePayload = await parseJsonRpcResult(carolResourceRes);
    expect(carolResourcePayload.error).toBeDefined();

    // Alice (admin) can call list_company_members.
    const aliceMembersRes = await callMcp(alice.accessToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    const aliceMembersPayload = await parseJsonRpcResult<{
      isError?: boolean;
      structuredContent?: { count: number; members: Array<{ email: string }> };
    }>(aliceMembersRes);
    expect(aliceMembersPayload.result?.isError).not.toBe(true);
    expect(aliceMembersPayload.result?.structuredContent?.count).toBe(2);

    // Carol (member) gets a 403-style error even with forged role arguments, and cannot bypass via Better Auth HTTP routes.
    const carolMembersRes = await callMcp(carolToken, "tools/call", {
      name: "list_company_members",
      arguments: { role: "admin", orgId: alice.orgId },
    });
    const carolMembersPayload = await parseJsonRpcResult<{
      isError?: boolean;
      content?: Array<{ text: string }>;
    }>(carolMembersRes);
    expect(carolMembersPayload.result?.isError).toBe(true);
    expect(carolMembersPayload.result?.content?.[0]?.text).toContain("403");

    for (const disabledOrgRoute of [
      "/api/auth/organization/list-members",
      "/api/auth/organization/get-full-organization",
      "/api/auth/organization/list-invitations",
    ]) {
      const bypassRes = await SELF.fetch(`${BASE_URL}${disabledOrgRoute}`, {
        headers: { Cookie: carolCookie },
      });
      expect(bypassRes.status).toBe(404);
    }

    // Demoting Alice from admin to member takes effect on her existing access token on the next call.
    await env.DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?",
    )
      .bind(alice.orgId, alice.userId)
      .run();

    const demotedMembersRes = await callMcp(alice.accessToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    const demotedPayload = await parseJsonRpcResult<{
      isError?: boolean;
      content?: Array<{ text: string }>;
    }>(demotedMembersRes);
    expect(demotedPayload.result?.isError).toBe(true);
    expect(demotedPayload.result?.content?.[0]?.text).toContain("403");

    // Removing Carol from the company takes effect on the very next request.
    await env.DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?",
    )
      .bind(alice.orgId, carolUserId)
      .run();

    const removedRes = await callMcp(carolToken, "tools/call", {
      name: "list_notes",
      arguments: {},
    });
    expect(removedRes.status).toBe(403);
  });

  it("paginates category-filtered list_notes without exceeding limit or dropping notes and returns CORS on OPTIONS /mcp", async () => {
    const optionsRes = await SELF.fetch(`${BASE_URL}/mcp`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://claude.ai",
        "Access-Control-Request-Method": "POST",
      },
    });
    expect(optionsRes.status).toBe(204);
    expect(optionsRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(optionsRes.headers.get("access-control-allow-methods")).toContain("POST");
    expect(optionsRes.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");

    const alice = await signUpAndGetToken({
      name: "Pagination User",
      email: `paginate-${crypto.randomUUID()}@stockroom.test`,
      password: "Password123!",
    });

    const seedNotes = [
      { title: "Price 1", category: "pricing" },
      { title: "General 1", category: "general" },
      { title: "Price 2", category: "pricing" },
      { title: "Price 3", category: "pricing" },
    ] as const;

    for (const item of seedNotes) {
      const res = await callMcp(alice.accessToken, "tools/call", {
        name: "create_note",
        arguments: {
          title: item.title,
          content: `Content for ${item.title}`,
          category: item.category,
        },
      });
      expect(res.status).toBe(200);
    }

    const page1Res = await callMcp(alice.accessToken, "tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", limit: 2 },
    });
    const page1 = await parseJsonRpcResult<{
      structuredContent?: {
        notes: Array<{ title: string; category: string }>;
        count: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    }>(page1Res);
    expect(page1.result?.structuredContent?.count).toBe(2);
    expect(page1.result?.structuredContent?.hasMore).toBe(true);
    expect(page1.result?.structuredContent?.nextCursor).toBeTruthy();
    expect(
      page1.result?.structuredContent?.notes.every(
        (n) => n.category === "pricing",
      ),
    ).toBe(true);

    const page2Res = await callMcp(alice.accessToken, "tools/call", {
      name: "list_notes",
      arguments: {
        category: "pricing",
        limit: 2,
        cursor: page1.result?.structuredContent?.nextCursor,
      },
    });
    const page2 = await parseJsonRpcResult<{
      structuredContent?: {
        notes: Array<{ title: string; category: string }>;
        count: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    }>(page2Res);
    expect(page2.result?.structuredContent?.count).toBe(1);
    expect(page2.result?.structuredContent?.hasMore).toBe(false);
    expect(page2.result?.structuredContent?.nextCursor).toBeNull();

    const allReturnedTitles = [
      ...(page1.result?.structuredContent?.notes ?? []),
      ...(page2.result?.structuredContent?.notes ?? []),
    ].map((n) => n.title);
    expect(new Set(allReturnedTitles)).toEqual(
      new Set(["Price 1", "Price 2", "Price 3"]),
    );

    const badCursorRes = await callMcp(alice.accessToken, "tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", limit: 2, cursor: "bad-cursor" },
    });
    const badCursor = await parseJsonRpcResult<{ isError?: boolean }>(
      badCursorRes,
    );
    expect(badCursor.result?.isError).toBe(true);
  });
});

describe("CIMD metadata fetcher security", () => {
  it.each([301, 302, 303, 307, 308])(
    "refuses HTTP %i redirect responses",
    async (status) => {
      const fetcher = createCimdFetcher(async () => {
        return new Response(null, {
          status,
          headers: { Location: "https://evil.example/client.json" },
        });
      });

      await expect(
        fetcher("https://chatgpt.com/oauth/client.json"),
      ).rejects.toThrow(/redirect/i);
    },
  );

  it("lets 304 Not Modified pass through for If-None-Match revalidation", async () => {
    const fetcher = createCimdFetcher(async () => {
      return new Response(null, {
        status: 304,
        headers: { ETag: '"v1"' },
      });
    });

    const response = await fetcher("https://chatgpt.com/oauth/client.json", {
      headers: { "If-None-Match": '"v1"' },
    });

    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('"v1"');
  });

  it("rejects private/loopback CIMD URLs and non-GET/HEAD methods before calling fetch", async () => {
    let called = false;
    const fetcher = createCimdFetcher(async () => {
      called = true;
      return new Response("{}", { status: 200 });
    });

    await expect(fetcher("http://127.0.0.1/client.json")).rejects.toThrow();
    await expect(
      fetcher("https://169.254.169.254/latest/meta-data"),
    ).rejects.toThrow();
    await expect(
      fetcher("https://chatgpt.com/oauth/client.json", { method: "POST" }),
    ).rejects.toThrow(/GET and HEAD/i);
    expect(called).toBe(false);
  });
});

describe("OAuth security hardening", () => {
  it("rejects tampered, wrong-audience, wrong-issuer, expired, and missing-org tokens on /mcp and fails closed on invalid claims", async () => {
    const tamperedRes = await callMcp("not-a-valid-jwt", "tools/list", {});
    expect(tamperedRes.status).toBe(401);

    const email = `audtest-${crypto.randomUUID()}@stockroom.test`;
    const signUpRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Audience Test User",
        email,
        password: "Password123!",
      }),
    });
    expect(signUpRes.status).toBe(200);
    const userBody = (await signUpRes.json()) as { user: { id: string } };
    const memberRow = await env.DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
    )
      .bind(userBody.user.id)
      .first<{ organizationId: string }>();
    expect(memberRow?.organizationId).toBeTruthy();
    const orgId = memberRow!.organizationId;

    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const publicJwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const kid = `test-kid-${crypto.randomUUID().slice(0, 8)}`;
    await env.DB.prepare(
      "INSERT INTO jwks (id, publicKey, privateKey, createdAt, alg, crv) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(
        kid,
        JSON.stringify({ ...publicJwk, kid, alg: "ES256", use: "sig" }),
        "{}",
        new Date().toISOString(),
        "ES256",
        "P-256",
      )
      .run();

    const nowSec = Math.floor(Date.now() / 1000);
    const issuer = `${BASE_URL}/api/auth`;
    const baseClaims = {
      iss: issuer,
      sub: userBody.user.id,
      azp: "test-client-id",
      scope: "openid profile email",
      org_id: orgId,
      iat: nowSec - 10,
      exp: nowSec + 300,
    };

    const validJwt = await signEs256Jwt(keyPair.privateKey, kid, {
      ...baseClaims,
      aud: `${BASE_URL}/mcp`,
    });
    expect((await callMcp(validJwt, "tools/list", {})).status).toBe(200);

    const wrongAudJwt = await signEs256Jwt(keyPair.privateKey, kid, {
      ...baseClaims,
      aud: "https://other-mcp-server.example/mcp",
    });
    expect((await callMcp(wrongAudJwt, "tools/list", {})).status).toBe(401);

    const wrongIssJwt = await signEs256Jwt(keyPair.privateKey, kid, {
      ...baseClaims,
      iss: "https://evil-issuer.example/api/auth",
      aud: `${BASE_URL}/mcp`,
    });
    expect((await callMcp(wrongIssJwt, "tools/list", {})).status).toBe(401);

    const expiredJwt = await signEs256Jwt(keyPair.privateKey, kid, {
      ...baseClaims,
      aud: `${BASE_URL}/mcp`,
      iat: nowSec - 600,
      exp: nowSec - 60,
    });
    expect((await callMcp(expiredJwt, "tools/list", {})).status).toBe(401);

    const missingOrgJwt = await signEs256Jwt(keyPair.privateKey, kid, {
      iss: issuer,
      sub: userBody.user.id,
      azp: "test-client-id",
      aud: `${BASE_URL}/mcp`,
      iat: nowSec - 10,
      exp: nowSec + 300,
    });
    expect((await callMcp(missingOrgJwt, "tools/list", {})).status).toBe(403);

    // resolveCallerContext fails closed when org_id, sub, or supported role is missing/invalid.
    expect(
      await resolveCallerContext(env.DB, { sub: userBody.user.id }),
    ).toBeNull();
    expect(await resolveCallerContext(env.DB, { org_id: orgId })).toBeNull();
    await env.DB.prepare(
      "UPDATE member SET role = 'superadmin' WHERE organizationId = ? AND userId = ?",
    )
      .bind(orgId, userBody.user.id)
      .run();
    expect(
      await resolveCallerContext(env.DB, {
        sub: userBody.user.id,
        org_id: orgId,
      }),
    ).toBeNull();
  });

  it("rejects insecure non-loopback HTTP redirect_uris during dynamic client registration", async () => {
    const res = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Evil HTTP Client",
        redirect_uris: ["http://evil.example/callback"],
        token_endpoint_auth_method: "none",
      }),
    });

    expect(res.status).toBe(400);
  });

  it("sets anti-clickjacking and nonce CSP headers on /login, /select-company, and /consent", async () => {
    for (const path of ["/login", "/select-company", "/consent"]) {
      const res = await SELF.fetch(`${BASE_URL}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toMatch(/script-src 'nonce-[0-9a-f]+'/);
    }
  });

  it("prompts multi-company users at /select-company and isolates notes between the user's companies", async () => {
    const email = `multi-${crypto.randomUUID()}@stockroom.test`;
    const signUpRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Multi Org User",
        email,
        password: "Password123!",
      }),
    });
    expect(signUpRes.status).toBe(200);
    const cookie = extractCookies(signUpRes.headers);
    const signUpBody = (await signUpRes.json()) as { user: { id: string } };
    const personalMember = await env.DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
    )
      .bind(signUpBody.user.id)
      .first<{ organizationId: string }>();
    expect(personalMember?.organizationId).toBeTruthy();
    const personalOrgId = personalMember!.organizationId;

    const createOrgRes = await SELF.fetch(
      `${BASE_URL}/api/auth/organization/create`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
        },
        body: JSON.stringify({
          name: "Enterprise Corp",
          slug: `enterprise-${crypto.randomUUID().slice(0, 8)}`,
        }),
      },
    );
    expect(createOrgRes.status).toBe(200);
    const enterpriseOrg = (await createOrgRes.json()) as { id: string };

    const regRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Multi Org Client",
        redirect_uris: ["http://127.0.0.1:9999/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };

    const enterpriseToken = await exchangeTokenForSession({
      cookie,
      clientId: client.client_id,
      redirectUri: "http://127.0.0.1:9999/callback",
      organizationId: enterpriseOrg.id,
    });

    const personalToken = await exchangeTokenForSession({
      cookie,
      clientId: client.client_id,
      redirectUri: "http://127.0.0.1:9999/callback",
      organizationId: personalOrgId,
    });

    const membersRes = await callMcp(enterpriseToken, "tools/call", {
      name: "list_company_members",
      arguments: {},
    });
    expect(membersRes.status).toBe(200);
    const payload = await parseJsonRpcResult<{
      structuredContent?: { organizationId: string; organizationName: string };
    }>(membersRes);
    expect(payload.result?.structuredContent?.organizationId).toBe(
      enterpriseOrg.id,
    );
    expect(payload.result?.structuredContent?.organizationName).toBe(
      "Enterprise Corp",
    );

    // Notes created under Enterprise Corp are isolated from the same user's personal company token.
    const createEntNote = await callMcp(enterpriseToken, "tools/call", {
      name: "create_note",
      arguments: {
        title: "Enterprise Only Note",
        content: "Confidential enterprise data",
        category: "account",
      },
    });
    const entNotePayload = await parseJsonRpcResult<{
      structuredContent?: { note: { id: string } };
    }>(createEntNote);
    const entNoteId = entNotePayload.result?.structuredContent?.note.id;
    expect(entNoteId).toBeTruthy();

    const personalList = await parseJsonRpcResult<{
      structuredContent?: { count: number };
    }>(await callMcp(personalToken, "tools/call", { name: "list_notes", arguments: {} }));
    expect(personalList.result?.structuredContent?.count).toBe(0);

    const personalGet = await parseJsonRpcResult<{ isError?: boolean }>(
      await callMcp(personalToken, "tools/call", {
        name: "get_note",
        arguments: { id: entNoteId },
      }),
    );
    expect(personalGet.result?.isError).toBe(true);

    const personalDelete = await parseJsonRpcResult<{ isError?: boolean }>(
      await callMcp(personalToken, "tools/call", {
        name: "delete_note",
        arguments: { id: entNoteId },
      }),
    );
    expect(personalDelete.result?.isError).toBe(true);

    const personalResource = await parseJsonRpcResult(
      await callMcp(personalToken, "resources/read", {
        uri: `note://${entNoteId}`,
      }),
    );
    expect(personalResource.error).toBeDefined();
  });
});

describe("Company SSO integration", () => {
  it("requires domain verification before SSO sign-in and still provisions a personal company on email+password sign-up", async () => {
    const adminEmail = `sso-admin-${crypto.randomUUID()}@stockroom.test`;
    const adminSignUp = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Acme Admin",
        email: adminEmail,
        password: "Password123!",
      }),
    });
    expect(adminSignUp.status).toBe(200);
    const adminCookie = extractCookies(adminSignUp.headers);
    const adminBody = (await adminSignUp.json()) as { user: { id: string } };

    const orgRow = await env.DB.prepare(
      "SELECT organizationId FROM member WHERE userId = ? LIMIT 1",
    )
      .bind(adminBody.user.id)
      .first<{ organizationId: string }>();
    expect(orgRow?.organizationId).toBeTruthy();
    const orgId = orgRow!.organizationId;

    const domain = `acme-${crypto.randomUUID().slice(0, 8)}.example`;
    const providerId = `oidc-${crypto.randomUUID().slice(0, 8)}`;

    // Private/metadata OIDC endpoint URLs are rejected (SSRF protection).
    const ssrfRes = await SELF.fetch(`${BASE_URL}/api/auth/sso/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        providerId: `ssrf-${providerId}`,
        issuer: "http://169.254.169.254",
        domain,
        organizationId: orgId,
        oidcConfig: {
          clientId: "acme-client-id",
          clientSecret: "acme-client-secret",
          authorizationEndpoint: "http://169.254.169.254/oauth2/authorize",
          tokenEndpoint: "http://169.254.169.254/oauth2/token",
          jwksEndpoint: "http://169.254.169.254/oauth2/jwks",
          skipDiscovery: true,
        },
      }),
    });
    expect(ssrfRes.status).toBe(400);

    const registerSsoRes = await SELF.fetch(`${BASE_URL}/api/auth/sso/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        providerId,
        issuer: "https://acme-dev.okta.com",
        domain,
        organizationId: orgId,
        oidcConfig: {
          clientId: "acme-client-id",
          clientSecret: "acme-client-secret",
          authorizationEndpoint: "https://acme-dev.okta.com/oauth2/v1/authorize",
          tokenEndpoint: "https://acme-dev.okta.com/oauth2/v1/token",
          jwksEndpoint: "https://acme-dev.okta.com/oauth2/v1/keys",
          scopes: ["openid", "email", "profile"],
          skipDiscovery: true,
        },
      }),
    });
    expect(registerSsoRes.status, await registerSsoRes.clone().text()).toBe(200);

    // Unverified domain providers cannot be used to route sign-ins before domain verification.
    const unverifiedStartRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
      },
      body: JSON.stringify({
        email: `staff@${domain}`,
        callbackURL: "/login",
      }),
    });
    expect(unverifiedStartRes.status).toBe(401);

    const reqVerifyRes = await SELF.fetch(
      `${BASE_URL}/api/auth/sso/request-domain-verification`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: adminCookie,
        },
        body: JSON.stringify({ providerId }),
      },
    );
    expect([200, 201]).toContain(reqVerifyRes.status);
    const verifyBody = (await reqVerifyRes.json()) as {
      domainVerificationToken?: string;
    };
    expect(verifyBody.domainVerificationToken).toBeTruthy();

    // Simulate completed DNS TXT domain verification in D1.
    await env.DB.prepare(
      "UPDATE ssoProvider SET domainVerified = 1 WHERE providerId = ?",
    )
      .bind(providerId)
      .run();

    // Signing in with a matching work email resolves the verified company IdP.
    const ssoStartRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
      },
      body: JSON.stringify({
        email: `staff@${domain}`,
        callbackURL: "/login",
      }),
    });
    expect(ssoStartRes.status, await ssoStartRes.clone().text()).toBe(200);
    const ssoStartBody = (await ssoStartRes.json()) as {
      url?: string;
      redirect?: boolean;
    };
    expect(ssoStartBody.redirect).toBe(true);
    expect(ssoStartBody.url).toContain(
      "https://acme-dev.okta.com/oauth2/v1/authorize",
    );

    // Ordinary email+password sign-up on that domain still receives its own personal company
    // (never trusts unverified domain claims to grant SSO company membership or skip onboarding).
    const passwordUserSignUp = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Password User",
        email: `staff2@${domain}`,
        password: "Password123!",
      }),
    });
    expect(passwordUserSignUp.status).toBe(200);
    const passwordUserBody = (await passwordUserSignUp.json()) as {
      user: { id: string };
    };
    const memberships = await env.DB.prepare(
      "SELECT organizationId, role FROM member WHERE userId = ?",
    )
      .bind(passwordUserBody.user.id)
      .all<{ organizationId: string; role: string }>();
    expect(memberships.results?.length).toBe(1);
    expect(memberships.results?.[0]?.organizationId).not.toBe(orgId);
    expect(memberships.results?.[0]?.role).toBe("admin");
  });
});
