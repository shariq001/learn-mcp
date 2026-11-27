import { exports } from "cloudflare:workers";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

let client: Client | undefined;

/**
 * Send a request through the Worker's real fetch handler.
 *
 * Production adds a Host header at the HTTP layer, but the in-process test
 * entry point does not, and the handler's DNS-rebinding check rejects a
 * request without one. So we set it from the URL, exactly as the network
 * would. Everything else is untouched.
 */
function fetchWorker(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const headers = new Headers(request.headers);
  headers.set("Host", new URL(request.url).host);

  return exports.default.fetch(new Request(request, { headers }));
}

/**
 * Connect a real MCP client to the Worker in-process, through the same default
 * export that `wrangler dev` and production serve, so these tests cover the
 * deployed path, not a mock.
 */
async function connect(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(
    new URL("http://localhost/mcp"),
    { fetch: fetchWorker },
  );

  const next = new Client(
    { name: "vitest", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  await next.connect(transport);

  client = next;
  return next;
}

afterEach(async () => {
  await client?.close();
  client = undefined;
});

describe("learn-mcp-step-01", () => {
  it("lists greet and get_time as read-only tools", async () => {
    const mcp = await connect();
    const { tools } = await mcp.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "get_time",
      "greet",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
    }
  });

  it("greets by name", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({
      name: "greet",
      arguments: { name: "Ada" },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      greeting: "Hello, Ada! Welcome to Stockroom.",
    });
  });

  it("keeps 20 concurrent calls to greet apart", async () => {
    const mcp = await connect();
    const names = Array.from(
      { length: 20 },
      (_, index) => `Learner ${index + 1}`,
    );

    const results = await Promise.all(
      names.map((name) =>
        mcp.callTool({ name: "greet", arguments: { name } }),
      ),
    );

    const greetings = results.map((result) => {
      expect(result.isError).toBeFalsy();
      return (result.structuredContent as { greeting: string }).greeting;
    });

    expect(greetings).toEqual(
      names.map((name) => `Hello, ${name}! Welcome to Stockroom.`),
    );
    expect(new Set(greetings).size).toBe(names.length);
  });

  it("returns the time in a named timezone", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      timezone: "Asia/Karachi",
    });
  });

  it("explains an unknown timezone instead of failing", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({
      name: "get_time",
      arguments: { timezone: "Mars/Olympus" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Unknown timezone");
  });

  it("rejects the GET stream removed in the 2026-07-28 spec", async () => {
    const response = await fetchWorker("http://localhost/mcp");

    expect(response.status).toBe(405);
  });
});
