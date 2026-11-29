import { env, exports } from "cloudflare:workers";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let client: Client | undefined;

type Note = {
  id: string;
  text: string;
  kind: string;
  createdAt: string;
};

type NoteList = {
  notes: Array<{ id: string; preview: string; kind: string; createdAt: string }>;
  nextCursor: string | null;
};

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

/** Empty the NOTES namespace between tests so each test starts clean. */
async function clearNotes(): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.NOTES.list({ prefix: "note:", cursor });
    await Promise.all(page.keys.map((key) => env.NOTES.delete(key.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor !== undefined);
}

beforeEach(clearNotes);

afterEach(async () => {
  await client?.close();
  client = undefined;
});

describe("learn-mcp-step-02 notes tools", () => {
  it("lists the four notes tools with titles and safety hints", async () => {
    const mcp = await connect();
    const { tools } = await mcp.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);

    for (const tool of tools) {
      expect(tool.title).toBeTruthy();
    }
  });

  it("creates a note and reads it back in full", async () => {
    const mcp = await connect();
    const created = await mcp.callTool({
      name: "create_note",
      arguments: {
        text: "Called Ali at Karachi Foods. Wants a price list on Friday.",
        kind: "call",
      },
    });

    expect(created.isError).toBeFalsy();
    const note = (created.structuredContent as { note: Note }).note;
    expect(note.id).toMatch(/^\d{13}-[0-9a-f]{8}$/);
    expect(note.kind).toBe("call");

    const read = await mcp.callTool({
      name: "get_note",
      arguments: { id: note.id },
    });

    expect(read.isError).toBeFalsy();
    expect((read.structuredContent as { note: Note }).note.text).toBe(
      note.text,
    );
  });

  it("defaults kind to other when the caller does not choose one", async () => {
    const mcp = await connect();
    const created = await mcp.callTool({
      name: "create_note",
      arguments: { text: "Follow up next week." },
    });

    expect((created.structuredContent as { note: Note }).note.kind).toBe(
      "other",
    );
  });

  it("lists the newest notes first and pages with a cursor", async () => {
    const mcp = await connect();
    const ids: string[] = [];

    for (const text of ["First note", "Second note", "Third note"]) {
      const created = await mcp.callTool({
        name: "create_note",
        arguments: { text },
      });
      ids.push((created.structuredContent as { note: Note }).note.id);
      // Keep creation times apart so the ordering is unambiguous.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const first = await mcp.callTool({
      name: "list_notes",
      arguments: { limit: 2 },
    });
    const firstPage = first.structuredContent as NoteList;

    expect(firstPage.notes.map((note) => note.id)).toEqual([ids[2], ids[1]]);
    expect(firstPage.notes[0]?.preview).toContain("Third note");
    expect(firstPage.nextCursor).toBeTruthy();

    const second = await mcp.callTool({
      name: "list_notes",
      arguments: { limit: 2, cursor: firstPage.nextCursor },
    });
    const secondPage = second.structuredContent as NoteList;

    expect(secondPage.notes.map((note) => note.id)).toEqual([ids[0]]);
    expect(secondPage.nextCursor).toBeNull();
  });

  it("keeps notes across separate connections, because KV is shared", async () => {
    const first = await connect();
    const created = await first.callTool({
      name: "create_note",
      arguments: { text: "Survives a new connection." },
    });
    const id = (created.structuredContent as { note: Note }).note.id;

    await first.close();
    client = undefined;

    const second = await connect();
    const read = await second.callTool({
      name: "get_note",
      arguments: { id },
    });

    expect(read.isError).toBeFalsy();
    expect((read.structuredContent as { note: Note }).note.text).toBe(
      "Survives a new connection.",
    );
  });

  it("deletes a note and explains when the id is already gone", async () => {
    const mcp = await connect();
    const created = await mcp.callTool({
      name: "create_note",
      arguments: { text: "Delete me." },
    });
    const id = (created.structuredContent as { note: Note }).note.id;

    const deleted = await mcp.callTool({
      name: "delete_note",
      arguments: { id },
    });
    expect(deleted.isError).toBeFalsy();
    expect(deleted.structuredContent).toEqual({ id });

    const read = await mcp.callTool({
      name: "get_note",
      arguments: { id },
    });
    expect(read.isError).toBe(true);

    const again = await mcp.callTool({
      name: "delete_note",
      arguments: { id },
    });
    expect(again.isError).toBe(true);
    expect(JSON.stringify(again.content)).toContain("list_notes");
  });

  it("rejects a note id the server did not issue", async () => {
    const mcp = await connect();
    const result = await mcp.callTool({
      name: "get_note",
      arguments: { id: "not-a-note-id" },
    });

    expect(result.isError).toBe(true);
  });

  it("keeps 20 concurrent creates apart", async () => {
    const mcp = await connect();
    const texts = Array.from(
      { length: 20 },
      (_, index) => `Note number ${index + 1}`,
    );

    await Promise.all(
      texts.map((text) =>
        mcp.callTool({ name: "create_note", arguments: { text } }),
      ),
    );

    const listed = await mcp.callTool({
      name: "list_notes",
      arguments: { limit: 50 },
    });
    const page = listed.structuredContent as NoteList;
    const previews = page.notes.map((note) => note.preview);

    expect(page.notes).toHaveLength(texts.length);
    for (const text of texts) {
      expect(previews).toContain(text);
    }
  });

  it("rejects the GET stream removed in the 2026-07-28 spec", async () => {
    const response = await fetchWorker("http://localhost/mcp");

    expect(response.status).toBe(405);
  });

  it("exposes saved notes as resources and reads them back", async () => {
    const mcp = await connect();
    await mcp.callTool({
      name: "create_note",
      arguments: { text: "Resource test note text.", kind: "meeting" },
    });

    const resourcesResult = await mcp.listResources();
    expect(resourcesResult.resources.length).toBeGreaterThan(0);
    const noteResource = resourcesResult.resources.find((r) => r.uri.startsWith("note://"));
    expect(noteResource).toBeDefined();

    const readResult = await mcp.readResource({ uri: noteResource!.uri });
    expect(readResult.contents).toHaveLength(1);
    const content = readResult.contents[0] as { text: string };
    expect(content.text).toContain("Resource test note text.");
  });

  it("exposes the summarize_notes prompt", async () => {
    const mcp = await connect();
    const promptsResult = await mcp.listPrompts();
    const prompt = promptsResult.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt?.title).toBeTruthy();

    const promptResult = await mcp.getPrompt({
      name: "summarize_notes",
      arguments: { tag: "call" },
    });
    expect(promptResult.messages.length).toBeGreaterThan(0);
    const msgContent = promptResult.messages[0]?.content as { text: string };
    expect(msgContent.text).toContain("call");
  });
});
