import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const greetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("Name of the person to greet."),
});

const greetOutputSchema = z.object({
  greeting: z.string(),
  name: z.string(),
});

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .max(100, "Timezone must be 100 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA time zone identifier (for example, 'UTC', 'Asia/Karachi', or 'America/New_York'). Defaults to 'UTC' when omitted.",
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string(),
  isoUtc: z.string(),
  formatted: z.string(),
});

/**
 * Factory called once per incoming request so no server or request state is
 * ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet User",
      description:
        "Return a friendly greeting addressed to the given name. Use this when the user asks to be greeted or wants a personalized hello message. Do not use this for time or date lookups (use get_time instead).",
      inputSchema: greetInputSchema,
      outputSchema: greetOutputSchema,
      annotations: {
        title: "Greet User",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom's MCP server.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time formatted for a given IANA time zone (defaults to UTC when omitted). Use this whenever the user asks for the current time or date in a city, region, or time zone. Do not use this for greeting someone (use greet instead).",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const resolvedTimezone = timezone ?? "UTC";

      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-US", {
          timeZone: resolvedTimezone,
          dateStyle: "full",
          timeStyle: "long",
        });
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${resolvedTimezone}". Provide a valid identifier such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }

      const now = new Date();
      const formatted = formatter.format(now);
      const isoUtc = now.toISOString();

      return {
        content: [
          {
            type: "text",
            text: `Current time in ${resolvedTimezone}: ${formatted} (UTC: ${isoUtc})`,
          },
        ],
        structuredContent: {
          timezone: resolvedTimezone,
          isoUtc,
          formatted,
        },
      };
    },
  );

  return server;
}
