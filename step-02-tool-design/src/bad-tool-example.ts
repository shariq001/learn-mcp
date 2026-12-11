import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed reference tool (not registered on the live server).
 * Compare with `list_notes`, `get_note`, `create_note`, and `delete_note` in `./server.ts`
 * and see `../tool-comparison.md` for why this design fails in real MCP clients.
 */
export function registerBadNoteTool(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      // Anti-pattern: no description, no title, no annotations, no outputSchema.
      // Anti-pattern: loose, undescribed schema mixing reads, writes, and deletes.
      inputSchema: z.object({
        action: z.string().optional(),
        id: z.string().optional(),
        data: z.string().optional(),
        extra: z.string().optional(),
      }),
    },
    async ({ action, id, data, extra }) => {
      if (action === "add") {
        const key = String(Date.now());
        await env.NOTES.put(`bad:${key}`, JSON.stringify({ data, extra }));
        // Anti-pattern: bare confirmation with no ID, title, or structuredContent.
        return {
          content: [{ type: "text", text: "ok" }],
        };
      }

      if (action === "get") {
        if (!id) {
          // Anti-pattern: throws instead of returning a recoverable tool error.
          throw new Error("missing id");
        }
        const value = await env.NOTES.get(`bad:${id}`);
        if (!value) {
          // Anti-pattern: opaque error code without isError: true or a next step.
          return {
            content: [{ type: "text", text: '{"error":"ERR_404"}' }],
          };
        }
        return {
          content: [{ type: "text", text: value }],
        };
      }

      if (action === "del" && id) {
        await env.NOTES.delete(`bad:${id}`);
        return {
          content: [{ type: "text", text: "done" }],
        };
      }

      return {
        content: [{ type: "text", text: "invalid" }],
      };
    },
  );
}
