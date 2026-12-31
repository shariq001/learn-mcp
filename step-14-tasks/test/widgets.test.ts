/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGET_URIS, fitOrdersPayload } from "../src/widgets/index";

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

async function signUpAndGetToken(email: string): Promise<string> {
  const redirectUri = "http://127.0.0.1:9999/callback";
  const registerRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `Widget Test Client (${email})`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registerRes.status).toBe(201);
  const registered = (await registerRes.json()) as { client_id: string };

  const signUpRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Widget Tester",
      email,
      password: "Password123!",
    }),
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
    method: "GET",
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
    const continueBody = (await continueRes.json()) as {
      url?: string;
      redirect?: string;
    };
    combinedCookie = [combinedCookie, extractCookies(continueRes.headers)]
      .filter(Boolean)
      .join("; ");
    const consentUrl = new URL(
      continueBody.url ?? continueBody.redirect ?? "",
      BASE_URL,
    );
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
  return tokenBody.access_token;
}

async function mcpRpc(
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
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  const body = await res.text();
  if (body.startsWith("event:")) {
    const dataLine = body
      .split(/\r?\n/)
      .find((line) => line.startsWith("data: "));
    return JSON.parse(dataLine!.slice(6));
  }
  return JSON.parse(body);
}

beforeAll(async () => {
  const migrations = (
    env as unknown as { TEST_MIGRATIONS?: D1Migration[] }
  ).TEST_MIGRATIONS;
  if (migrations) {
    await applyD1Migrations(env.DB, migrations);
  }
});

describe("Step 09: MCP Apps widgets and UI resources", () => {
  it("registers app tools with ui:// resource links and no orgId inputs", async () => {
    const token = await signUpAndGetToken(`widgets-${Date.now()}@example.com`);
    const listRes = await mcpRpc(token, "tools/list");
    const tools = listRes.result.tools as Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
      _meta?: { ui?: { resourceUri?: string }; "ui/resourceUri"?: string };
    }>;

    const byName = new Map(tools.map((t) => [t.name, t]));
    const expected: Record<string, string> = {
      list_orders: WIDGET_URIS.ordersTable,
      get_sales_summary: WIDGET_URIS.salesChart,
      open_order_form: WIDGET_URIS.orderForm,
      create_order: WIDGET_URIS.orderForm,
    };

    for (const [toolName, expectedUri] of Object.entries(expected)) {
      const tool = byName.get(toolName);
      expect(tool, `${toolName} should be registered`).toBeDefined();
      const resourceUri =
        tool?._meta?.ui?.resourceUri ?? tool?._meta?.["ui/resourceUri"];
      expect(resourceUri).toBe(expectedUri);
      const props = tool?.inputSchema?.properties ?? {};
      expect(props).not.toHaveProperty("orgId");
      expect(props).not.toHaveProperty("organizationId");
    }
  });

  it("serves self-contained React HTML bundles for every ui:// resource", async () => {
    const token = await signUpAndGetToken(`resources-${Date.now()}@example.com`);
    const listRes = await mcpRpc(token, "resources/list");
    const resources = listRes.result.resources as Array<{
      uri: string;
      mimeType?: string;
    }>;

    for (const uri of Object.values(WIDGET_URIS)) {
      const entry = resources.find((r) => r.uri === uri);
      expect(entry, `${uri} should appear in resources/list`).toBeDefined();
      expect(entry?.mimeType).toBe(RESOURCE_MIME_TYPE);

      const readRes = await mcpRpc(token, "resources/read", { uri });
      const content = readRes.result.contents[0] as {
        uri: string;
        mimeType: string;
        text: string;
      };
      expect(content.uri).toBe(uri);
      expect(content.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(content.text).toContain("<!doctype html>");
      expect(content.text).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
      expect(content.text).not.toMatch(/<link[^>]+href=["']https?:\/\//i);
    }
  });

  it("caps oversized order payloads under 120KB", () => {
    const bigRows = Array.from({ length: 1500 }, (_, i) => ({
      order_id: `ord-${i}`,
      order_date: "2026-12-01",
      customer_id: `cust-${i}`,
      customer_name: "A".repeat(80),
      item_count: 3,
      order_total: "99.99",
    }));
    const fitted = fitOrdersPayload(bigRows);
    expect(fitted.truncated).toBeGreaterThan(0);
    expect(JSON.stringify(fitted.rows).length).toBeLessThanOrEqual(120_000);
  });
});
