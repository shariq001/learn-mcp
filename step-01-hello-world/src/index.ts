import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// One handler for the whole Worker, created when it starts.
//
// It keeps no request data: for every request it calls createServer(), which
// builds a fresh McpServer and registers the tools. Nothing at module scope
// may remember a request, because requests run concurrently and may land in
// different isolates.
const handler = createMcpHandler(createServer, {
  route: "/mcp",
  legacy: "stateless",
});

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const { pathname } = new URL(request.url);

    // A human opening the Worker URL in a browser gets a hint, not a 404.
    if (pathname === "/") {
      return new Response(
        "Stockroom MCP server. Connect a client to POST /mcp.\n",
        { headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }

    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
