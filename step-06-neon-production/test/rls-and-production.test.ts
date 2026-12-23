/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, getConnectionString, withPgClient } from "../src/db";
import salesToolsSource from "../src/sales-tools.ts?raw";

const BASE_URL = "http://localhost:8787";

const BUSINESS_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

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
      client_name: `RLS Test Client (${options.email})`,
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
  const selectCompanyUrl = new URL(authRes.headers.get("location") ?? "", BASE_URL);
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

  const consentRes = await SELF.fetch(`${BASE_URL}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: BASE_URL,
      Cookie: combinedCookie,
    },
    body: JSON.stringify({
      accept: true,
      oauth_query: consentUrl.search.slice(1),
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

async function callMcp(accessToken: string, method: string, params: unknown) {
  return SELF.fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function parseJsonRpcResult<T = Record<string, unknown>>(res: Response) {
  const text = await res.text();
  if (text.startsWith("data:") || text.includes("\ndata:")) {
    const dataLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith("data:"))
      ?.slice(5)
      .trim();
    return JSON.parse(dataLine ?? "{}") as {
      result?: T;
      error?: { code: number; message: string };
    };
  }
  return JSON.parse(text) as {
    result?: T;
    error?: { code: number; message: string };
  };
}

async function cleanupOrg(orgId: string) {
  await forTenant(
    { orgId },
    async (client) => {
      await client.query("DELETE FROM public.order_items WHERE org_id = $1;", [orgId]);
      await client.query("DELETE FROM public.orders WHERE org_id = $1;", [orgId]);
      await client.query("DELETE FROM public.products WHERE org_id = $1;", [orgId]);
      await client.query("DELETE FROM public.customers WHERE org_id = $1;", [orgId]);
      await client.query("DELETE FROM public.categories WHERE org_id = $1;", [orgId]);
    },
    getConnectionString(env),
  );
}

describe("Production data access, RLS, and data matrix", () => {
  beforeAll(async () => {
    const testEnv = env as unknown as {
      DB: D1Database;
      TEST_MIGRATIONS: D1Migration[];
    };
    await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);
  });

  it("enforces NOBYPASSRLS on mcp_connector and FORCE ROW LEVEL SECURITY on every business table", async () => {
    await withPgClient(getConnectionString(env), async (client) => {
      const roleRes = await client.query<{
        rolname: string;
        rolbypassrls: boolean;
        rolsuper: boolean;
      }>(
        "SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'mcp_connector';",
      );
      expect(roleRes.rows.length).toBe(1);
      expect(roleRes.rows[0]!.rolbypassrls).toBe(false);
      expect(roleRes.rows[0]!.rolsuper).toBe(false);

      const rlsRes = await client.query<{
        relname: string;
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]);`,
        [[...BUSINESS_TABLES]],
      );
      expect(rlsRes.rows.length).toBe(BUSINESS_TABLES.length);
      for (const row of rlsRes.rows) {
        expect(row.relrowsecurity).toBe(true);
        expect(row.relforcerowsecurity).toBe(true);
      }

      // Fail-closed check: as mcp_connector (NOBYPASSRLS) with no app.tenant_id set,
      // reads see 0 rows and writes are rejected.
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE mcp_connector;");
      const emptyRead = await client.query<{ cnt: number }>(
        "SELECT COUNT(*)::int AS cnt FROM public.orders;",
      );
      expect(emptyRead.rows[0]!.cnt).toBe(0);
      await expect(
        client.query(
          "INSERT INTO public.categories (org_id, category_id, name) VALUES ('unauth-org', 'cat-x', 'X');",
        ),
      ).rejects.toThrow();
      await client.query("ROLLBACK");
    });
  }, 60_000);

  it("supports list_orders, get_sales_summary, create_order, and passes the cross-tenant data matrix", async () => {
    const companyA = await signUpAndGetToken({
      name: "Matrix Owner A",
      email: `matrix-a-${crypto.randomUUID()}@example.com`,
      password: "Password123!",
    });
    const companyB = await signUpAndGetToken({
      name: "Matrix Owner B",
      email: `matrix-b-${crypto.randomUUID()}@example.com`,
      password: "Password123!",
    });

    try {
      // Seed isolated test data directly under each tenant's context.
      await forTenant(
        { orgId: companyA.orgId },
        async (client) => {
          await client.query(
            "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat-a', 'Hardware');",
            [companyA.orgId],
          );
          await client.query(
            "INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, 'cust-a', 'Acme A', 'a@acme.test', 'Karachi');",
            [companyA.orgId],
          );
          await client.query(
            "INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price) VALUES ($1, 'prod-a1', 'cat-a', 'Scanner', 50.00), ($1, 'prod-a2', 'cat-a', 'Printer', 120.00);",
            [companyA.orgId],
          );
        },
        getConnectionString(env),
      );

      await forTenant(
        { orgId: companyB.orgId },
        async (client) => {
          await client.query(
            "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat-b', 'Supplies');",
            [companyB.orgId],
          );
          await client.query(
            "INSERT INTO public.customers (org_id, customer_id, name, email, city) VALUES ($1, 'cust-b', 'Beta B', 'b@beta.test', 'Lahore');",
            [companyB.orgId],
          );
          await client.query(
            "INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price) VALUES ($1, 'prod-b1', 'cat-b', 'Labels', 15.00);",
            [companyB.orgId],
          );
        },
        getConnectionString(env),
      );

      // 1. Company A creates two orders so we can test create_order + cursor pagination.
      const create1 = await parseJsonRpcResult<{
        isError?: boolean;
        structuredContent: { order: { orderId: string; orderTotal: string } };
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "create_order",
          arguments: {
            customerId: "cust-a",
            orderDate: "2026-12-01",
            items: [{ productId: "prod-a1", quantity: 2 }],
          },
        }),
      );
      expect(create1.result?.isError).not.toBe(true);
      expect(create1.result?.structuredContent.order.orderTotal).toBe("100.00");

      const create2 = await parseJsonRpcResult<{
        isError?: boolean;
        structuredContent: { order: { orderId: string; orderTotal: string } };
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "create_order",
          arguments: {
            customerId: "cust-a",
            orderDate: "2026-12-02",
            items: [{ productId: "prod-a2", quantity: 1 }],
          },
        }),
      );
      expect(create2.result?.isError).not.toBe(true);
      expect(create2.result?.structuredContent.order.orderTotal).toBe("120.00");

      // Company B creates one order.
      const createB = await parseJsonRpcResult<{ isError?: boolean }>(
        await callMcp(companyB.accessToken, "tools/call", {
          name: "create_order",
          arguments: {
            customerId: "cust-b",
            orderDate: "2026-12-03",
            items: [{ productId: "prod-b1", quantity: 3 }],
          },
        }),
      );
      expect(createB.result?.isError).not.toBe(true);

      // 2. Paginated list_orders for Company A (limit 1 -> page 1 + cursor -> page 2).
      const page1 = await parseJsonRpcResult<{
        structuredContent: {
          orders: Array<{ order_id: string }>;
          hasMore: boolean;
          nextCursor: string | null;
        };
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "list_orders",
          arguments: { limit: 1 },
        }),
      );
      expect(page1.result?.structuredContent.orders.length).toBe(1);
      expect(page1.result?.structuredContent.hasMore).toBe(true);
      expect(page1.result?.structuredContent.nextCursor).toBeTruthy();

      const page2 = await parseJsonRpcResult<{
        structuredContent: {
          orders: Array<{ order_id: string }>;
          hasMore: boolean;
        };
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "list_orders",
          arguments: {
            limit: 1,
            cursor: page1.result?.structuredContent.nextCursor,
          },
        }),
      );
      expect(page2.result?.structuredContent.orders.length).toBe(1);
      expect(page2.result?.structuredContent.hasMore).toBe(false);

      // 3. get_sales_summary for Company A only sees Company A's $220.00 total.
      const summaryA = await parseJsonRpcResult<{
        structuredContent: {
          totals: { total_orders: number; total_revenue: string };
        };
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "get_sales_summary",
          arguments: { groupBy: "month" },
        }),
      );
      expect(summaryA.result?.structuredContent.totals.total_orders).toBe(2);
      expect(summaryA.result?.structuredContent.totals.total_revenue).toBe("220.00");

      // 4. Identical "not found" errors for missing vs other-company customer/product.
      const missingCust = await parseJsonRpcResult<{
        isError?: boolean;
        content: Array<{ text: string }>;
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "create_order",
          arguments: {
            customerId: "cust-does-not-exist",
            items: [{ productId: "prod-a1", quantity: 1 }],
          },
        }),
      );
      const otherCompanyCust = await parseJsonRpcResult<{
        isError?: boolean;
        content: Array<{ text: string }>;
      }>(
        await callMcp(companyA.accessToken, "tools/call", {
          name: "create_order",
          arguments: {
            customerId: "cust-b",
            items: [{ productId: "prod-a1", quantity: 1 }],
          },
        }),
      );
      expect(missingCust.result?.isError).toBe(true);
      expect(otherCompanyCust.result?.isError).toBe(true);
      expect(otherCompanyCust.result?.content[0]?.text).toBe(
        missingCust.result?.content[0]?.text,
      );

      // 5. Data-matrix check across every business table under Company A's context as mcp_connector.
      await forTenant(
        { orgId: companyA.orgId },
        async (client) => {
          await client.query("SET LOCAL ROLE mcp_connector;");
          for (const table of BUSINESS_TABLES) {
            const crossRead = await client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM public.${table} WHERE org_id = $1;`,
              [companyB.orgId],
            );
            expect(crossRead.rows[0]!.cnt).toBe(0);
          }

          await expect(
            client.query(
              "INSERT INTO public.categories (org_id, category_id, name) VALUES ($1, 'cat-spoof', 'Spoof');",
              [companyB.orgId],
            ),
          ).rejects.toThrow();
        },
        getConnectionString(env),
      );
    } finally {
      await cleanupOrg(companyA.orgId);
      await cleanupOrg(companyB.orgId);
    }
  }, 120_000);

  it("checks every business table query in src/sales-tools.ts includes an org_id filter", () => {
    const queryMatches = salesToolsSource.match(/`[^`]*?(?:FROM|INTO)\s+public\.\w+[^`]*?`/g) ?? [];
    expect(queryMatches.length).toBeGreaterThan(0);
    for (const sql of queryMatches) {
      if (sql.includes("information_schema")) continue;
      if (sql.includes("INSERT INTO")) {
        expect(sql).toMatch(/\(\s*org_id\b/);
      } else if (sql.includes("${conditions.join") || sql.includes("${whereClause}")) {
        expect(salesToolsSource).toMatch(/conditions:\s*string\[\]\s*=\s*\["o\.org_id = \$1"\]/);
      } else {
        expect(sql).toMatch(/WHERE[\s\S]*org_id\s*=/);
      }
    }
  });
});
