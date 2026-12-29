/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, getConnectionString, getConnectionStringForTenant, withPgClient } from "../../src/db";
import {
  createTenantEnvelope,
  resolveTenantContext,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";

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

async function exchangeTokenForSession(options: {
  cookie: string;
  clientId: string;
  redirectUri: string;
  organizationId: string;
}): Promise<string> {
  const { codeVerifier, codeChallenge } = await pkcePair();
  const state = crypto.randomUUID();
  const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", options.clientId);
  authUrl.searchParams.set("redirect_uri", options.redirectUri);
  authUrl.searchParams.set("scope", "openid profile email");
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

  const authRes = await SELF.fetch(authUrl.toString(), {
    headers: { Cookie: options.cookie },
    redirect: "manual",
  });
  expect(authRes.status).toBe(302);
  const location = authRes.headers.get("location")!;
  const selectCompanyUrl = new URL(location, BASE_URL);
  let combinedCookie = [options.cookie, extractCookies(authRes.headers)]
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
      body: JSON.stringify({ organizationId: options.organizationId }),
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
    const continueBody = (await continueRes.json()) as { redirect?: string; url?: string };
    combinedCookie = [combinedCookie, extractCookies(continueRes.headers)]
      .filter(Boolean)
      .join("; ");
    const nextUrl = new URL(continueBody.url ?? continueBody.redirect ?? "", BASE_URL);
    consentQuery = nextUrl.search.slice(1);
  }

  const consentRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Cookie: combinedCookie,
    },
    body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
  });
  expect(consentRes.status).toBe(200);
  const consentBody = (await consentRes.json()) as { url?: string; redirectURI?: string };
  const callbackUrl = new URL(consentBody.url ?? consentBody.redirectURI ?? "");
  const code = callbackUrl.searchParams.get("code")!;

  const tokenRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      code_verifier: codeVerifier,
    }).toString(),
  });
  expect(tokenRes.status).toBe(200);
  const tokenBody = (await tokenRes.json()) as { access_token: string };
  return tokenBody.access_token;
}

async function signUpAndGetToken(options: {
  name: string;
  email: string;
  password: string;
}): Promise<{
  accessToken: string;
  userId: string;
  orgId: string;
  cookie: string;
  clientId: string;
  redirectUri: string;
}> {
  const redirectUri = "http://127.0.0.1:9999/callback";
  const registerRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: `Tenancy Test (${options.email})`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(registerRes.status).toBe(201);
  const registered = (await registerRes.json()) as { client_id: string };

  const signUpRes = await SELF.fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
    },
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
  const orgId = memberRow!.organizationId;

  const accessToken = await exchangeTokenForSession({
    cookie,
    clientId: registered.client_id,
    redirectUri,
    organizationId: orgId,
  });

  return {
    accessToken,
    userId,
    orgId,
    cookie,
    clientId: registered.client_id,
    redirectUri,
  };
}

async function mcpCall(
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
      id: crypto.randomUUID(),
      method,
      params,
    }),
  });

  const text = await res.text();
  if (res.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = text
      .split("\n")
      .find((line) => line.startsWith("data: "));
    return {
      status: res.status,
      body: dataLine ? JSON.parse(dataLine.slice(6)) : null,
    };
  }
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
  };
}

describe("Tenant helpers & router (unit)", () => {
  it("builds tenant-scoped KV keys, DO names, and TenantEnvelopes", () => {
    const ctx = { orgId: "org-alpha", userId: "user-1" };
    expect(tenantKey(ctx, "settings")).toBe("org:org-alpha:settings");
    expect(tenantKey(ctx, "rate", "daily")).toBe("org:org-alpha:rate:daily");
    expect(tenantObjectName(ctx, "draft")).toBe("org:org-alpha:draft");
    expect(createTenantEnvelope(ctx, "req-42")).toEqual({
      orgId: "org-alpha",
      userId: "user-1",
      requestId: "req-42",
    });

    expect(() => tenantKey({ orgId: "bad:id" }, "settings")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
  });

  it("routes shared-tier tenants to HYPERDRIVE and enterprise-tier tenants to their dedicated binding", () => {
    const fakeEnv = {
      HYPERDRIVE: { connectionString: "postgres://shared-db" },
      HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://enterprise-db" },
    };

    expect(
      getConnectionStringForTenant(
        { orgId: "org-a", tier: "shared", dbBinding: "HYPERDRIVE" },
        fakeEnv,
      ),
    ).toBe("postgres://shared-db");

    expect(
      getConnectionStringForTenant(
        {
          orgId: "org-b",
          tier: "enterprise",
          dbBinding: "HYPERDRIVE_ENTERPRISE",
        },
        fakeEnv,
      ),
    ).toBe("postgres://enterprise-db");
  });
});

describe("Cross-tenant isolation suite (shared vs dedicated)", () => {
  beforeAll(async () => {
    const migrations = (env as unknown as { TEST_MIGRATIONS?: D1Migration[] })
      .TEST_MIGRATIONS;
    if (migrations && migrations.length > 0) {
      await applyD1Migrations(env.DB, migrations);
    }
  });

  it("blocks cross-tenant access across tools, KV cache, RLS without WHERE, company switching, and removed members", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const companyA = await signUpAndGetToken({
      name: "Shared Admin",
      email: `shared-admin-${suffix}@example.com`,
      password: "Password123!",
    });
    const companyB = await signUpAndGetToken({
      name: "Enterprise Admin",
      email: `ent-admin-${suffix}@example.com`,
      password: "Password123!",
    });

    // Register Company A as shared and Company B as enterprise in tenants table
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR REPLACE INTO tenants (org_id, tier, db_binding) VALUES (?, 'shared', 'HYPERDRIVE')",
      ).bind(companyA.orgId),
      env.DB.prepare(
        "INSERT OR REPLACE INTO tenants (org_id, tier, db_binding) VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')",
      ).bind(companyB.orgId),
    ]);

    // 1. Verify resolveTenantContext returns live tier and rejects unknown org/user
    const resolvedB = await resolveTenantContext(env.DB, {
      sub: companyB.userId,
      org_id: companyB.orgId,
    });
    expect(resolvedB).toEqual({
      orgId: companyB.orgId,
      userId: companyB.userId,
      role: "admin",
      tier: "enterprise",
      dbBinding: "HYPERDRIVE_ENTERPRISE",
    });

    // 2. Verify no MCP tool accepts org_id or user_id as input
    const toolsRes = await mcpCall(companyA.accessToken, "tools/list");
    expect(toolsRes.status, `tools/list failed: ${JSON.stringify(toolsRes.body)}`).toBe(200);
    const tools = toolsRes.body.result.tools as Array<{
      name: string;
      inputSchema?: { properties?: Record<string, unknown> };
    }>;
    for (const tool of tools) {
      const props = Object.keys(tool.inputSchema?.properties ?? {});
      expect(props).not.toContain("org_id");
      expect(props).not.toContain("orgId");
      expect(props).not.toContain("user_id");
      expect(props).not.toContain("userId");
    }

    // 3. KV isolation: Company A updates settings, Company B must not see them
    const updateA = await mcpCall(companyA.accessToken, "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "EUR", fiscalYearStart: 4, salesThreshold: 2500 },
    });
    expect(updateA.status, `updateA failed: ${JSON.stringify(updateA.body)}`).toBe(200);
    expect(updateA.body.result.isError).not.toBe(true);

    // Populate KV cache for Company A
    const getA = await mcpCall(companyA.accessToken, "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });
    expect(getA.body.result.structuredContent.currency).toBe("EUR");

    // Company B reads settings -> gets its own default USD, never EUR
    const getB = await mcpCall(companyB.accessToken, "tools/call", {
      name: "get_company_settings",
      arguments: {},
    });
    expect(getB.body.result.structuredContent.currency).toBe("USD");
    expect(getB.body.result.structuredContent.orgId).toBe(companyB.orgId);

    // 4. Switching to a company the user doesn't belong to must fail
    const badSwitch = await SELF.fetch(
      `${BASE_URL}/api/auth/organization/set-active`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: companyA.cookie,
        },
        body: JSON.stringify({ organizationId: companyB.orgId }),
      },
    );
    expect(badSwitch.ok).toBe(false);

    // 5. Seed data in Postgres for Company A and Company B, then test RLS with WHERE removed
    await withPgClient(getConnectionString(), async (client) => {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE mcp_connector");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        companyB.orgId,
      ]);
      await client.query(
        `INSERT INTO public.customers (customer_id, org_id, name, email, city)
         VALUES ($1, $2, 'Ent Customer', 'ent@example.com', 'Karachi')
         ON CONFLICT DO NOTHING`,
        [crypto.randomUUID(), companyB.orgId],
      );
      await client.query("COMMIT");
    });

    const leakedRows = await forTenant(
      { orgId: companyA.orgId, tier: "shared", dbBinding: "HYPERDRIVE" },
      async (client) => {
        await client.query("SET LOCAL ROLE mcp_connector");
        // Intentionally omit WHERE clause: RLS must still block Company B's rows
        const res = await client.query<{ org_id: string }>(
          "SELECT org_id FROM public.customers",
        );
        return res.rows;
      },
    );
    expect(
      leakedRows.some((row) => row.org_id === companyB.orgId),
    ).toBe(false);

    // 6. Invite a member to Company A, verify email-mismatch is 403, then accept as invitee
    const inviteeEmail = `invitee-${suffix}@example.com`;
    const inviteRes = await mcpCall(companyA.accessToken, "tools/call", {
      name: "invite_member",
      arguments: { email: inviteeEmail, role: "member" },
    });
    expect(inviteRes.body.result.isError).not.toBe(true);
    const invitationId = inviteRes.body.result.structuredContent
      .invitationId as string;

    // Company B's user tries to accept Company A's invitation -> 403
    const wrongAccept = await SELF.fetch(`${BASE_URL}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: companyB.cookie,
      },
      body: JSON.stringify({ invitationId }),
    });
    expect(wrongAccept.status).toBe(403);

    // Sign up invitee, accept invitation, and get token scoped to Company A
    const invitee = await signUpAndGetToken({
      name: "Invitee User",
      email: inviteeEmail,
      password: "Password123!",
    });
    const acceptOk = await SELF.fetch(`${BASE_URL}/api/invitations/accept`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: invitee.cookie,
      },
      body: JSON.stringify({ invitationId }),
    });
    expect(acceptOk.status).toBe(200);

    const inviteeTokenForA = await exchangeTokenForSession({
      cookie: invitee.cookie,
      clientId: invitee.clientId,
      redirectUri: invitee.redirectUri,
      organizationId: companyA.orgId,
    });

    // Member cannot call admin-only update_company_settings -> 403-style error
    const memberUpdate = await mcpCall(inviteeTokenForA, "tools/call", {
      name: "update_company_settings",
      arguments: { currency: "GBP" },
    });
    expect(memberUpdate.body.result.isError).toBe(true);
    expect(memberUpdate.body.result.content[0].text).toContain("403");

    // 7. Remove member -> their existing token is rejected on the very next call
    const removeRes = await mcpCall(companyA.accessToken, "tools/call", {
      name: "remove_member",
      arguments: { email: inviteeEmail },
    });
    expect(removeRes.body.result.isError).not.toBe(true);

    const afterRemoval = await mcpCall(inviteeTokenForA, "tools/call", {
      name: "list_my_companies",
      arguments: {},
    });
    expect(afterRemoval.status).toBe(403);
  }, 60_000);
});
