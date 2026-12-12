import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created once at module level; holds no request state and invokes createServer() per request.
const handler = createMcpHandler(
  () =>
    createServer({
      onResourcesChanged: () => handler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
