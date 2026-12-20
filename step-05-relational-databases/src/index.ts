import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, resolveCallerContext } from "./auth";
import { renderConsentPage, renderLoginPage, renderSelectCompanyPage } from "./pages";
import { createServer } from "./server";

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
            caller = await resolveCallerContext(env.DB, claims);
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
        name: "learn-mcp-step-05",
        mcpEndpoint: "/mcp",
      });
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
