import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth } from "./auth";
import {
  handleOrderImportsBatch,
  handleOrderImportsDlqBatch,
} from "./import-consumer";
import {
  renderAcceptInvitationPage,
  renderConsentPage,
  renderLoginPage,
  renderSelectCompanyPage,
} from "./pages";
import { createServer } from "./server";
import { type JsonRpcRequestLike, maybeHandleTaskRpc } from "./tasks";

export { UserState } from "./user-state";
export { SalesReportWorkflow } from "./sales-report-workflow";
import { resolveTenantContext } from "./tenant";

// Created once at module level; holds no request state and reads caller identity via AsyncLocalStorage.
const handler = createMcpHandler(
  () =>
    createServer({
      onResourcesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

function withPublicCors(response: Response): Response {
  const headers = new Headers(response.headers);
  if (!headers.has("Access-Control-Allow-Origin")) {
    headers.set("Access-Control-Allow-Origin", "*");
  }
  const existingExpose = headers.get("Access-Control-Expose-Headers");
  if (!existingExpose) {
    headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  } else if (!existingExpose.toLowerCase().includes("www-authenticate")) {
    headers.set("Access-Control-Expose-Headers", `${existingExpose}, WWW-Authenticate`);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function corsPreflightResponse(methods = "GET, POST, OPTIONS"): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": methods,
      "Access-Control-Allow-Headers":
        "Content-Type, Accept, Authorization, mcp-protocol-version",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/mcp") {
      if (request.method === "OPTIONS") {
        return corsPreflightResponse("GET, POST, DELETE, OPTIONS");
      }

      const auth = createAuth(env);
      const origin = new URL(env.BETTER_AUTH_URL).origin;
      const protectedMcp = requireMcpAuth(
        auth,
        async (authenticatedReq, claims) => {
          let caller;
          try {
            caller = await resolveTenantContext(env.DB, claims);
          } catch {
            return Response.json(
              {
                jsonrpc: "2.0",
                error: {
                  code: -32000,
                  message:
                    "Service temporarily unavailable: unable to verify company membership.",
                },
                id: null,
              },
              { status: 503 },
            );
          }

          if (!caller) {
            return Response.json(
              {
                jsonrpc: "2.0",
                error: {
                  code: -32001,
                  message:
                    "Forbidden: caller is not an active member of this company.",
                },
                id: null,
              },
              { status: 403 },
            );
          }

          const authedCtx = {
            waitUntil: ctx.waitUntil.bind(ctx),
            passThroughOnException: ctx.passThroughOnException.bind(ctx),
            props: caller,
          } as unknown as ExecutionContext;

          if (
            authenticatedReq.method === "POST" &&
            authenticatedReq.headers
              .get("content-type")
              ?.includes("application/json")
          ) {
            const rawBody = await authenticatedReq.clone().text();
            let parsed: JsonRpcRequestLike | null = null;
            try {
              const maybe = JSON.parse(rawBody);
              if (maybe && typeof maybe === "object" && !Array.isArray(maybe)) {
                parsed = maybe as JsonRpcRequestLike;
              }
            } catch {
              parsed = null;
            }

            if (parsed) {
              const taskResponse = await maybeHandleTaskRpc(parsed, caller, env);
              if (taskResponse) {
                return taskResponse;
              }

              if (parsed.method === "initialize") {
                const initRes = await handler(authenticatedReq, env, authedCtx);
                const contentType = initRes.headers.get("content-type") ?? "";
                if (contentType.includes("application/json")) {
                  try {
                    const json = (await initRes.clone().json()) as {
                      result?: { capabilities?: Record<string, unknown> };
                    };
                    if (json?.result?.capabilities) {
                      json.result.capabilities.tasks = {
                        list: {},
                        cancel: {},
                        requests: {
                          tools: {
                            call: {},
                          },
                        },
                      };
                      return Response.json(json, {
                        status: initRes.status,
                        headers: initRes.headers,
                      });
                    }
                  } catch {
                    // Fall through with original response if SSE or non-JSON.
                  }
                }
                return initRes;
              }
            }
          }

          return handler(authenticatedReq, env, authedCtx);
        },
        {
          resource: `${origin}/mcp`,
        },
      );

      const response = await protectedMcp(request);
      return withPublicCors(response);
    }

    if (url.pathname === "/login" && request.method === "GET") {
      return renderLoginPage();
    }

    if (url.pathname === "/select-company" && request.method === "GET") {
      return renderSelectCompanyPage();
    }

    if (url.pathname === "/consent" && request.method === "GET") {
      return renderConsentPage();
    }

    if (url.pathname === "/accept-invitation" && request.method === "GET") {
      return renderAcceptInvitationPage();
    }

    if (url.pathname === "/api/invitations/accept" && request.method === "POST") {
      const auth = createAuth(env);
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session?.user) {
        return Response.json(
          { error: "Unauthorized: sign in with the invited email first." },
          { status: 401 },
        );
      }

      const body = (await request.json().catch(() => ({}))) as {
        invitationId?: unknown;
      };
      const invitationId =
        typeof body.invitationId === "string" ? body.invitationId.trim() : "";
      if (!invitationId) {
        return Response.json(
          { error: "invitationId is required." },
          { status: 400 },
        );
      }

      const invitation = await env.DB.prepare(
        `SELECT id, organizationId, email, role, status, expiresAt
         FROM invitation
         WHERE id = ?
         LIMIT 1`,
      )
        .bind(invitationId)
        .first<{
          id: string;
          organizationId: string;
          email: string;
          role: string;
          status: string;
          expiresAt: string | number;
        }>();

      if (!invitation) {
        return Response.json({ error: "Invitation not found." }, { status: 404 });
      }
      if (invitation.status !== "pending") {
        return Response.json(
          { error: `Invitation is already ${invitation.status}.` },
          { status: 409 },
        );
      }

      const expiresAtMs =
        typeof invitation.expiresAt === "number"
          ? invitation.expiresAt
          : Date.parse(String(invitation.expiresAt));
      if (Number.isFinite(expiresAtMs) && expiresAtMs < Date.now()) {
        return Response.json(
          { error: "Invitation has expired." },
          { status: 410 },
        );
      }

      const userEmail = session.user.email.trim().toLowerCase();
      if (userEmail !== invitation.email.trim().toLowerCase()) {
        return Response.json(
          {
            error:
              "Forbidden: signed-in user's email does not match this invitation.",
          },
          { status: 403 },
        );
      }

      const memberRole = invitation.role === "admin" ? "admin" : "member";
      const memberId = crypto.randomUUID();
      const now = new Date().toISOString();

      await env.DB.batch([
        env.DB.prepare(
          `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt)
           VALUES (?, ?, ?, ?, ?)`,
        ).bind(memberId, invitation.organizationId, session.user.id, memberRole, now),
        env.DB.prepare(
          `UPDATE invitation SET status = 'accepted' WHERE id = ?`,
        ).bind(invitation.id),
      ]);

      const orgRow = await env.DB.prepare(
        "SELECT name FROM organization WHERE id = ? LIMIT 1",
      )
        .bind(invitation.organizationId)
        .first<{ name: string }>();

      return Response.json({
        accepted: true,
        organizationId: invitation.organizationId,
        organizationName: orgRow?.name ?? null,
        role: memberRole,
      });
    }

    if (url.pathname.startsWith("/.well-known/")) {
      if (request.method === "OPTIONS") {
        return corsPreflightResponse("GET, HEAD, OPTIONS");
      }
      const auth = createAuth(env);
      const response = await auth.handler(request);
      return withPublicCors(response);
    }

    if (url.pathname.startsWith("/api/auth/")) {
      const auth = createAuth(env);
      return auth.handler(request);
    }

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        name: "learn-mcp-step-14",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },

  async queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    if (
      batch.queue === "learn-mcp-step-14-order-imports-dlq" ||
      batch.queue.endsWith("-dlq")
    ) {
      await handleOrderImportsDlqBatch(batch, env);
      return;
    }

    await handleOrderImportsBatch(batch, env);
  },
} satisfies ExportedHandler<Env>;
