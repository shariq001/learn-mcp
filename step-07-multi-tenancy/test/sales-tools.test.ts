/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, getConnectionString, withPgClient } from "../src/db";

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
      client_name: `Sales Test Client (${options.email})`,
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
  const selectCompanyLocation = authRes.headers.get("location") ?? "";
  const selectCompanyUrl = new URL(selectCompanyLocation, BASE_URL);
  expect(selectCompanyUrl.pathname).toBe("/select-company");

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

async function seedOrg(orgId: string) {
  await withPgClient(getConnectionString(env), async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'demo-org', true)");
    const categories = await client.query<{ category_id: string; name: string }>(
      "SELECT category_id, name FROM public.categories WHERE org_id = 'demo-org'",
    );
    const customers = await client.query<{
      customer_id: string;
      name: string;
      email: string;
      city: string;
    }>("SELECT customer_id, name, email, city FROM public.customers WHERE org_id = 'demo-org'");
    const products = await client.query<{
      product_id: string;
      category_id: string;
      name: string;
      catalog_price: string;
    }>("SELECT product_id, category_id, name, catalog_price FROM public.products WHERE org_id = 'demo-org'");
    const orders = await client.query<{
      order_id: string;
      customer_id: string;
      order_date: string;
    }>("SELECT order_id, customer_id, order_date::text AS order_date FROM public.orders WHERE org_id = 'demo-org'");
    const orderItems = await client.query<{
      order_id: string;
      product_id: string;
      quantity: number;
      unit_price: string;
    }>("SELECT order_id, product_id, quantity, unit_price FROM public.order_items WHERE org_id = 'demo-org'");

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    if (categories.rows.length > 0) {
      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name)
         SELECT $1, * FROM UNNEST($2::text[], $3::text[])
         ON CONFLICT DO NOTHING;`,
        [orgId, categories.rows.map((r) => r.category_id), categories.rows.map((r) => r.name)],
      );
    }
    if (customers.rows.length > 0) {
      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, city)
         SELECT $1, * FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[])
         ON CONFLICT DO NOTHING;`,
        [
          orgId,
          customers.rows.map((r) => r.customer_id),
          customers.rows.map((r) => r.name),
          customers.rows.map((r) => r.email),
          customers.rows.map((r) => r.city),
        ],
      );
    }
    if (products.rows.length > 0) {
      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
         SELECT $1, * FROM UNNEST($2::text[], $3::text[], $4::text[], $5::numeric[])
         ON CONFLICT DO NOTHING;`,
        [
          orgId,
          products.rows.map((r) => r.product_id),
          products.rows.map((r) => r.category_id),
          products.rows.map((r) => r.name),
          products.rows.map((r) => r.catalog_price),
        ],
      );
    }
    if (orders.rows.length > 0) {
      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
         SELECT $1, * FROM UNNEST($2::text[], $3::text[], $4::date[])
         ON CONFLICT DO NOTHING;`,
        [
          orgId,
          orders.rows.map((r) => r.order_id),
          orders.rows.map((r) => r.customer_id),
          orders.rows.map((r) => r.order_date),
        ],
      );
    }
    if (orderItems.rows.length > 0) {
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT $1, * FROM UNNEST($2::text[], $3::text[], $4::int[], $5::numeric[])
         ON CONFLICT DO NOTHING;`,
        [
          orgId,
          orderItems.rows.map((r) => r.order_id),
          orderItems.rows.map((r) => r.product_id),
          orderItems.rows.map((r) => r.quantity),
          orderItems.rows.map((r) => r.unit_price),
        ],
      );
    }
    await client.query("COMMIT");
  });
}

async function cleanupOrg(orgId: string) {
  await forTenant({ orgId }, async (client) => {
    await client.query("DELETE FROM public.order_items WHERE org_id = $1;", [orgId]);
    await client.query("DELETE FROM public.orders WHERE org_id = $1;", [orgId]);
    await client.query("DELETE FROM public.products WHERE org_id = $1;", [orgId]);
    await client.query("DELETE FROM public.customers WHERE org_id = $1;", [orgId]);
    await client.query("DELETE FROM public.categories WHERE org_id = $1;", [orgId]);
  }, getConnectionString(env));
}

describe("Neon Postgres sales tools (real database)", () => {
  beforeAll(async () => {
    const migrations = (
      env as Env & { TEST_MIGRATIONS?: D1Migration[] }
    ).TEST_MIGRATIONS;
    if (migrations?.length) {
      await applyD1Migrations(env.DB, migrations);
    }
  });

  it("describe_schema, answer_business_question, and compare_designs work against real Postgres with strict org_id isolation", async () => {
    const orgA = await signUpAndGetToken({
      name: "Sales Owner A",
      email: `sales-a-${crypto.randomUUID()}@stockroom.test`,
      password: "Password123!",
    });

    const orgB = await signUpAndGetToken({
      name: "Sales Owner B",
      email: `sales-b-${crypto.randomUUID()}@other.test`,
      password: "Password123!",
    });

    await seedOrg(orgA.orgId);

    try {
      // 1. describe_schema
      const schemaRes = await callMcp(orgA.accessToken, "tools/call", {
        name: "describe_schema",
        arguments: { table: "all" },
      });
      expect(schemaRes.status, await schemaRes.clone().text()).toBe(200);
      const schemaPayload = await parseJsonRpcResult<{
        isError?: boolean;
        structuredContent?: {
          tables: Array<{
            table: string;
            constraints: Array<{ constraint_type: string; columns: string[] }>;
          }>;
        };
      }>(schemaRes);
      expect(schemaPayload.result?.isError).not.toBe(true);
      const tableNames = schemaPayload.result?.structuredContent?.tables.map(
        (t) => t.table,
      );
      expect(tableNames).toEqual([
        "customers",
        "categories",
        "products",
        "orders",
        "order_items",
      ]);
      for (const t of schemaPayload.result?.structuredContent?.tables ?? []) {
        const pk = t.constraints.find((c) => c.constraint_type === "PRIMARY KEY");
        expect(pk?.columns).toContain("org_id");
      }

      // 2. answer_business_question + tenant isolation
      const resA = await callMcp(orgA.accessToken, "tools/call", {
        name: "answer_business_question",
        arguments: { question: "monthly_revenue", limit: 12 },
      });
      expect(resA.status).toBe(200);
      const payloadA = await parseJsonRpcResult<{
        isError?: boolean;
        structuredContent?: { organizationId: string; count: number; rows: unknown[] };
      }>(resA);
      expect(payloadA.result?.isError).not.toBe(true);
      expect(payloadA.result?.structuredContent?.organizationId).toBe(orgA.orgId);
      expect(payloadA.result?.structuredContent?.count).toBe(12);

      const resB = await callMcp(orgB.accessToken, "tools/call", {
        name: "answer_business_question",
        arguments: { question: "monthly_revenue", limit: 12 },
      });
      expect(resB.status).toBe(200);
      const payloadB = await parseJsonRpcResult<{
        structuredContent?: { organizationId: string; count: number };
      }>(resB);
      expect(payloadB.result?.structuredContent?.organizationId).toBe(orgB.orgId);
      expect(payloadB.result?.structuredContent?.count).toBe(0);

      // 3. compare_designs
      const compareRes = await callMcp(orgA.accessToken, "tools/call", {
        name: "compare_designs",
        arguments: { comparison: "order_totals_integrity" },
      });
      expect(compareRes.status).toBe(200);
      const comparePayload = await parseJsonRpcResult<{
        isError?: boolean;
        structuredContent?: {
          flatRows: Array<{ flat_rows: number; distinct_orders: number }>;
          normalizedRows: Array<{ order_items_rows: number; distinct_orders: number }>;
        };
      }>(compareRes);
      expect(comparePayload.result?.isError).not.toBe(true);
      expect(comparePayload.result?.structuredContent?.flatRows[0]?.flat_rows).toBe(34);
      expect(
        comparePayload.result?.structuredContent?.normalizedRows[0]?.order_items_rows,
      ).toBe(37);
      expect(comparePayload.result?.structuredContent?.flatRows[0]?.distinct_orders).toBe(
        comparePayload.result?.structuredContent?.normalizedRows[0]?.distinct_orders,
      );
    } finally {
      await cleanupOrg(orgA.orgId);
    }
  }, 60_000);
});
