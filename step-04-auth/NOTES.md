Live MCP URL: `https://learn-mcp-step-04.muhammadshariq.workers.dev/mcp`

# Step 04 Notes: `learn-mcp-step-04`

> **Done when:** All `/mcp` requests require a verified OAuth 2.1 token bound to the caller's chosen company, Better Auth + D1 manages users/companies/roles/SSO cleanly in Claude and ChatGPT, and all automated isolation & security tests pass.

## What Was Built & Architectural Choices

- **Step 03 -> Step 04:** Added OAuth 2.1 protection (`@better-auth/mcp`, `@better-auth/cimd`, `jwt()`, `organization()`, `@better-auth/sso`) in front of the existing Stockroom notes tools, `note://{id}` resources, and `summarize_notes` prompt, plus an admin-only `list_company_members` tool.
- **Why D1 stores auth data while KV stores notes:** Keeping identity tables (`user`, `session`, `organization`, `member`, `oauth*`, `ssoProvider`) in Cloudflare D1 isolates authentication state and relational role checks from customer note payloads in Workers KV (and later Neon business data).
- **Explicit company binding & per-request verification:** Every new OAuth authorization routes through `/select-company` -> `/api/auth/organization/set-active` -> `/consent`, binding the chosen company into `org_id` on the access token. On every `/mcp` call, `resolveCallerContext` re-checks active membership and role in D1.
- **Tenant & user key isolation:** Note keys in Workers KV use `org:<orgId>:user:<userId>:note:<noteId>` built strictly from the verified token/session (`orgId`, `userId`), never from tool arguments, and Better Auth's organization directory endpoints (`/organization/list-members`, `/get-full-organization`, `/list-invitations`) are disabled so `list_company_members` stays admin-only.

## How to Run Locally

1. Install dependencies: `cd step-04-auth && npm install`
2. Configure local secrets: copy `.dev.vars.example` to `.dev.vars` and replace `BETTER_AUTH_SECRET` with a unique 32+ character random secret.
3. Apply local D1 migrations: `npx cf d1 migrations apply 8fa667f1-69e6-4a07-b11d-6d49b6100e33 --local`
4. Verify types and run tests (Workers runtime): `npm run typecheck && npm test`
5. Start locally (`npm run dev`, port `8787`) or deploy to Cloudflare (`npx cf deploy` after `npx cf d1 migrations apply 8fa667f1-69e6-4a07-b11d-6d49b6100e33` and `npx cf workers secrets update BETTER_AUTH_SECRET`).

## How Company SSO and the Connector's OAuth Sign-In Fit Together

Our server uses **two distinct OAuth/OIDC relationships**:

1. **Connector OAuth (Claude / ChatGPT ↔ Our Better Auth Server):**
   When a user adds our `/mcp` URL in Claude or ChatGPT, the AI client runs an OAuth 2.1 Authorization Code + PKCE flow against our server (`/.well-known/oauth-protected-resource/mcp` → `/.well-known/oauth-authorization-server/api/auth` → `/api/auth/oauth2/authorize` → `/api/auth/oauth2/token`). Our Better Auth server (`@better-auth/mcp` + `@better-auth/cimd`) issues the JWT access token bound to `aud: "<origin>/mcp"` and `org_id`.
2. **Company SSO (Our Better Auth Server ↔ Client Company's IdP, e.g., Okta / Microsoft Entra ID):**
   On our `/login` screen, a user can choose **Company SSO** (`POST /api/auth/sign-in/sso`) instead of email + password. `@better-auth/sso` redirects their browser to their company's registered OIDC or SAML identity provider (`ssoProvider` in D1), verifies the IdP's response, and establishes a Better Auth session.
3. **Keeping authorization rules inside our server:**
   SSO only answers **"who is this person?"** It never decides what tools they can call or grants admin rights. `@better-auth/sso`'s `organizationProvisioning` adds SSO users to the linked `organizationId` with `defaultRole: "member"`, and `resolveCallerContext` still checks D1's `member` table on every `/mcp` call (`list_company_members` still requires `role === "admin"` in D1, and notes stay scoped to `org:<orgId>:user:<userId>:note:<noteId>`).

## Enterprise-Managed Authorization vs. SSO (and ID-JAG Requirements)

### How Enterprise-Managed Authorization differs from SSO
- **Browser SSO (`@better-auth/sso`):** Interactive, per-user browser login. When an employee connects the MCP server in Claude or ChatGPT, a browser tab opens `/login`, redirects to the company IdP, signs in, and returns to `/consent` so the employee approves access.
- **Enterprise-Managed Authorization (MCP `io.modelcontextprotocol/enterprise-managed-authorization` extension):** Admin-governed, non-interactive authorization. The employee is already signed in to an enterprise AI client (managed by their IT department). Instead of opening a browser consent screen per employee, the company's IdP (e.g., Okta) evaluates admin-configured access policies once and issues an **ID-JAG** (Identity Assertion JWT Authorization Grant, built on RFC 8693 Token Exchange + RFC 7523 JWT Bearer Assertions) to the AI client, which exchanges it directly at our `/api/auth/oauth2/token` endpoint for an MCP access token.

### What our auth server would need to accept an ID-JAG
To support Enterprise-Managed Authorization, our token endpoint (`/api/auth/oauth2/token`) would need to accept the `urn:ietf:params:oauth:grant-type:jwt-bearer` grant with an `assertion` carrying an `id-jag` token and perform all of the following before minting our own access token:
1. **Verify the cryptographic signature** against the enterprise IdP's published JWKS keys (fetched from the registered `ssoProvider` / trusted IdP discovery metadata, never from an untrusted URL in the token header).
2. **Validate `iss` (issuer)** against the registered/trusted company IdP issuer in D1.
3. **Validate `aud` (audience) and `resource` independently:** require the ID-JAG's `aud` to match our authorization server's issuer/token endpoint strictly per the MCP Enterprise-Managed Authorization profile, and separately validate the requested target `resource` (`<origin>/mcp`) plus enforce the granted scopes on the issued token.
4. **Validate `exp` (and `iat` / `nbf`)** to reject expired assertions, plus `jti` replay protection if required.
5. **Map `sub` (and `email` for existing accounts)** to a user record and the corresponding company (`organizationId`) linked to that trusted IdP, and verify active company membership in D1.
6. **Mint our own short-lived MCP access token** scoped to our `/mcp` resource, granted scopes, and that `org_id` (never passing the ID-JAG or upstream IdP token through to tools).

### Better Auth support status (checked in `@better-auth/mcp`, `@better-auth/oauth-provider`, `@better-auth/sso` v1.7.30)
- **Not supported natively yet:** Inspecting the installed Better Auth `1.7.30` packages (`@better-auth/mcp`, `@better-auth/oauth-provider`, `@better-auth/sso`) shows no built-in support for `enterprise-managed-authorization` or `id-jag` (`urn:ietf:params:oauth:token-type:id-jag`) token exchange out of the box. Per the step instructions, this is **not** custom-built here and will wait until Better Auth adds native support.

---

## Practice Questions

*(Add your answers before checking `<details>` in `README.md`, e.g.: `Practice: 1 B, 2 C, ...`)*

## Project Defence

- Video link: https://www.loom.com/share/71b31e3e0a03464fb8b2232d17801ce1

## Reflection

- What I learned: we have updated our mcp from standard to behind an authentication layer so platforms know who called the mcp. Individuals and both companys can signup through our MCP along with company SSO. We have separate database in Cloudfare D1 for Authentication of users. 
- What was hard and how I got past it: Initially when i was working with this step there was an issue with the connectivity of the mcp with the platforms so i restarted this step from scratch again and then rebuild with proper things then i get to know the authentication was not properly linked that was causing issue. then it got resolved and works fine now. 
- What I will learn next on my own: How strict can we go up with this authentication and how can be separate for each session like when i was connecting again the mcp on same browser it auto fills and i just have to click connect. reconnecting on the same browser now always sends you to /select-company so you explicitly pick your company workspace (or click Switch account / Sign in with SSO to re-enter credentials).
