import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * DELIBERATELY BADLY DESIGNED TOOL (Anti-pattern example)
 *
 * Flaws in this tool:
 * 1. Vague name (`doStuff`) — gives the model zero hint about what operation it performs.
 * 2. Missing description — Claude has to guess what parameters it takes and what it returns.
 * 3. Loose schema (`z.any()` or untyped string) — accepts garbage input, leading to runtime failures.
 * 4. No annotations — host cannot determine if it's read-only or destructive.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "doStuff",
    {
      // NO DESCRIPTION PROVIDED
      inputSchema: z.object({
        query: z.string(), // Loose schema: accepts anything, no max length or regex validation
      }),
    },
    async ({ query }) => {
      return {
        content: [{ type: "text", text: `Did stuff with: ${query}` }],
      };
    },
  );
}
