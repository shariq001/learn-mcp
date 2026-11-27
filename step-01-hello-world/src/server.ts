import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Build a fresh MCP server for one request.
 *
 * The stateless handler in index.ts calls this for every request, so a tool
 * may close over request-scoped values later (the tenant in step 7) without
 * leaking them into another request.
 */
export function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-01", version: "0.1.0" },
    {
      instructions:
        "Stockroom's hello-world server. Call greet to check the connection, and get_time for the current time in a named timezone.",
    },
  );

  server.registerTool(
    "greet",
    {
      description:
        "Return a friendly greeting for a person's name. Use it to check that this server is reachable.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(80)
          .describe("The person's name, for example 'Ada'."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting to show the user."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;

      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time. Pass an IANA timezone such as 'Asia/Karachi'; defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "IANA timezone name, for example 'Asia/Karachi'. Defaults to UTC.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string(),
        iso: z.string().describe("The same instant in ISO 8601 form, in UTC."),
        formatted: z.string().describe("The instant formatted for people."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A wrong timezone is the caller's mistake, not a server failure:
        // return a result the model can read and correct, instead of throwing.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `${formatted} (${zone})` }],
        structuredContent: {
          timezone: zone,
          iso: now.toISOString(),
          formatted,
        },
      };
    },
  );

  return server;
}
