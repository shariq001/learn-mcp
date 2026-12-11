import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const NOTE_KEY_PREFIX = "note:";
const NOTE_CATEGORIES = ["account", "follow_up", "pricing", "general"] as const;

type NoteCategory = (typeof NOTE_CATEGORIES)[number];

interface NoteMetadata {
  title: string;
  accountName?: string;
  category: NoteCategory;
  updatedAt: string;
}

const noteSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  content: z.string(),
  accountName: z.string().optional(),
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string(),
  updatedAt: z.string(),
});

type Note = z.infer<typeof noteSchema>;

const noteSummarySchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  accountName: z.string().optional(),
  category: z.enum(NOTE_CATEGORIES),
  updatedAt: z.string(),
});

type NoteSummary = z.infer<typeof noteSummarySchema>;

const listNotesInputSchema = z.object({
  category: z
    .enum(["all", ...NOTE_CATEGORIES])
    .default("all")
    .describe(
      "Filter by note category ('account', 'follow_up', 'pricing', 'general'), or 'all' to return every category.",
    ),
  limit: z
    .number()
    .int()
    .min(1, "Limit must be at least 1.")
    .max(50, "Limit cannot exceed 50 notes per page.")
    .default(20)
    .describe("Maximum number of note summaries to return (1–50). Defaults to 20."),
  cursor: z
    .string()
    .trim()
    .min(1, "Cursor must not be empty when provided.")
    .max(500, "Cursor is too long.")
    .optional()
    .describe("Pagination cursor returned by a previous list_notes call."),
});

const listNotesOutputSchema = z.object({
  notes: z.array(noteSummarySchema),
  count: z.number().int(),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

const getNoteInputSchema = z.object({
  id: z
    .string()
    .trim()
    .uuid("Note ID must be a valid UUID. Call list_notes to look up valid note IDs.")
    .describe(
      "Unique UUID of the note to retrieve (obtained from list_notes or create_note).",
    ),
});

const getNoteOutputSchema = z.object({
  note: noteSchema,
});

const createNoteInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title must not be empty. Provide a short title (1–120 characters).")
    .max(120, "Title must be 120 characters or fewer.")
    .describe("Short, descriptive title for the note (1–120 characters)."),
  content: z
    .string()
    .trim()
    .min(1, "Content must not be empty. Provide the note body text (1–10,000 characters).")
    .max(10000, "Content must be 10,000 characters or fewer.")
    .describe("Full body text of the note (1–10,000 characters)."),
  category: z
    .enum(NOTE_CATEGORIES)
    .default("general")
    .describe(
      "Category for the note: 'account' for customer details, 'follow_up' for next steps or reminders, 'pricing' for quotes or price lists, or 'general' otherwise.",
    ),
  accountName: z
    .string()
    .trim()
    .min(1, "Account name must not be empty when provided, or omit this field.")
    .max(100, "Account name must be 100 characters or fewer.")
    .optional()
    .describe(
      "Optional customer or company name the note relates to (for example, 'Karachi Foods').",
    ),
});

const createNoteOutputSchema = z.object({
  note: noteSchema,
});

const deleteNoteInputSchema = z.object({
  id: z
    .string()
    .trim()
    .uuid("Note ID must be a valid UUID. Call list_notes to look up valid note IDs before deleting.")
    .describe(
      "Unique UUID of the note to permanently delete (obtained from list_notes).",
    ),
});

const deleteNoteOutputSchema = z.object({
  deleted: z.boolean(),
  id: z.string().uuid(),
  title: z.string(),
});

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function keyToId(keyName: string): string {
  return keyName.startsWith(NOTE_KEY_PREFIX)
    ? keyName.slice(NOTE_KEY_PREFIX.length)
    : keyName;
}

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

type ReadNoteResult =
  | { ok: true; note: Note }
  | { ok: false; error: ReturnType<typeof toolError> };

async function readStoredNote(
  id: string,
  notFoundMessage: string,
): Promise<ReadNoteResult> {
  let raw: unknown;
  try {
    raw = await env.NOTES.get(noteKey(id), "json");
  } catch {
    return {
      ok: false,
      error: toolError(
        `Could not read note "${id}" from storage. Call list_notes to verify available notes or try again.`,
      ),
    };
  }

  if (raw === null) {
    return { ok: false, error: toolError(notFoundMessage) };
  }

  const parsed = noteSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: toolError(
        `Stored data for note "${id}" is invalid or corrupted. Call list_notes to inspect other notes or delete_note to remove it.`,
      ),
    };
  }

  return { ok: true, note: parsed.data };
}

function toSummary(note: Note): NoteSummary {
  return {
    id: note.id,
    title: note.title,
    accountName: note.accountName,
    category: note.category,
    updatedAt: note.updatedAt,
  };
}

/**
 * Factory called once per incoming request so no server or request state is
 * ever shared across concurrent calls in module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer(
    {
      name: "learn-mcp-step-02",
      version: "0.1.0",
    },
    {
      instructions:
        "Stockroom's account notes server for sales reps. Store, list, read, and delete customer account notes, call logs, pricing requests, and sales follow-up reminders here rather than built-in chat memory. Call list_notes first when you need a note's UUID.",
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List Account Notes",
      description:
        "Show, browse, check, or list saved Stockroom sales and account notes (IDs, titles, categories, account names, and timestamps, without full body text). Use this when the user asks to view, find, or check notes, or when you need a note ID before calling get_note or delete_note. Do not use this to read a note's full content (use get_note) or to save a new note (use create_note).",
      inputSchema: listNotesInputSchema,
      outputSchema: listNotesOutputSchema,
      annotations: {
        title: "List Account Notes",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ category, limit, cursor }) => {
      const summaries: NoteSummary[] = [];
      let currentCursor = cursor;
      let nextCursor: string | null = null;
      let hasMore = false;

      const listPage = async (pageLimit: number, pageCursor?: string) => {
        try {
          return await env.NOTES.list<NoteMetadata>({
            prefix: NOTE_KEY_PREFIX,
            limit: pageLimit,
            cursor: pageCursor,
          });
        } catch {
          return null;
        }
      };

      const appendMatchingKey = async (
        key: KVNamespaceListKey<NoteMetadata, string>,
      ) => {
        const id = keyToId(key.name);
        if (key.metadata) {
          if (category === "all" || key.metadata.category === category) {
            summaries.push({
              id,
              title: key.metadata.title,
              accountName: key.metadata.accountName,
              category: key.metadata.category,
              updatedAt: key.metadata.updatedAt,
            });
          }
          return;
        }

        const stored = await readStoredNote(id, "");
        if (
          stored.ok &&
          (category === "all" || stored.note.category === category)
        ) {
          summaries.push(toSummary(stored.note));
        }
      };

      if (category === "all") {
        const listed = await listPage(limit, currentCursor);
        if (!listed) {
          return toolError(
            currentCursor
              ? "Invalid or expired pagination cursor. Call list_notes without a cursor to start from the first page."
              : "Unable to list notes from storage right now. Please try again.",
          );
        }

        for (const key of listed.keys) {
          await appendMatchingKey(key);
        }

        hasMore = !listed.list_complete;
        nextCursor = listed.list_complete ? null : listed.cursor;
      } else {
        // Scan KV pages up to a safe cap when filtering by category so cursor boundaries stay aligned.
        const maxPages = 5;
        for (let page = 0; page < maxPages; page++) {
          const listed = await listPage(100, currentCursor);
          if (!listed) {
            return toolError(
              currentCursor
                ? "Invalid or expired pagination cursor. Call list_notes without a cursor to start from the first page."
                : "Unable to list notes from storage right now. Please try again.",
            );
          }

          for (const key of listed.keys) {
            await appendMatchingKey(key);
          }

          hasMore = !listed.list_complete;
          nextCursor = listed.list_complete ? null : listed.cursor;
          currentCursor = listed.list_complete ? undefined : listed.cursor;

          if (listed.list_complete || summaries.length >= limit) {
            break;
          }
        }
      }

      const summaryText =
        summaries.length === 0
          ? category === "all"
            ? "No notes found. Use create_note to save a new note."
            : `No notes found in category "${category}". Try category "all" or use create_note to add one.`
          : [
              `Found ${summaries.length} note${summaries.length === 1 ? "" : "s"}${category === "all" ? "" : ` in "${category}"`}:`,
              ...summaries.map(
                (n) =>
                  `- ${n.title} (${n.category}${n.accountName ? `, ${n.accountName}` : ""}) [id: ${n.id}]`,
              ),
              ...(hasMore && nextCursor
                ? [`More notes available. Pass cursor="${nextCursor}" to load the next page.`]
                : []),
            ].join("\n");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: {
          notes: summaries,
          count: summaries.length,
          nextCursor,
          hasMore,
        },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Get Account Note",
      description:
        "Read, open, or retrieve the full content and details of a single saved Stockroom account note by its UUID. Use this when the user asks to read, open, review, or summarize a specific note. If you do not have the note ID yet, call list_notes first. Do not use this to create or delete notes.",
      inputSchema: getNoteInputSchema,
      outputSchema: getNoteOutputSchema,
      annotations: {
        title: "Get Account Note",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      const result = await readStoredNote(
        id,
        `Note "${id}" was not found. Call list_notes to see existing note IDs.`,
      );
      if (!result.ok) {
        return result.error;
      }

      const { note } = result;
      return {
        content: [
          {
            type: "text",
            text: `${note.title} (${note.category}${note.accountName ? `, ${note.accountName}` : ""}) [id: ${note.id}]\n\n${note.content}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create Account Note",
      description:
        "Save, log, jot down, record, or create a new Stockroom sales or account note (call summary, pricing request, or customer follow-up reminder) in Workers KV. Use this when the user asks to save, record, jot down, or remember a customer or sales note. Do not use this to view existing notes (use list_notes or get_note).",
      inputSchema: createNoteInputSchema,
      outputSchema: createNoteOutputSchema,
      annotations: {
        title: "Create Account Note",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, content, category, accountName }) => {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();

      const note: Note = {
        id,
        title,
        content,
        ...(accountName ? { accountName } : {}),
        category,
        createdAt: now,
        updatedAt: now,
      };

      const metadata: NoteMetadata = {
        title,
        ...(accountName ? { accountName } : {}),
        category,
        updatedAt: now,
      };

      try {
        await env.NOTES.put(noteKey(id), JSON.stringify(note), { metadata });
      } catch {
        return toolError(
          "Unable to save note right now because storage write failed. Please retry create_note.",
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `Created note "${title}" (${category}${accountName ? `, ${accountName}` : ""}) with id ${id}.`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete Account Note",
      description:
        "Remove or permanently delete a saved Stockroom account note or reminder by its UUID. Use this only when the user explicitly asks to delete or remove a specific note. If you do not already know the note ID, call list_notes first to confirm the exact note before deleting.",
      inputSchema: deleteNoteInputSchema,
      outputSchema: deleteNoteOutputSchema,
      annotations: {
        title: "Delete Account Note",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let rawText: string | null;
      try {
        rawText = await env.NOTES.get(noteKey(id), "text");
      } catch {
        return toolError(
          `Could not check note "${id}" in storage before deleting. Call list_notes to verify note IDs and try again.`,
        );
      }

      if (rawText === null) {
        return toolError(
          `Cannot delete note "${id}": no note exists with that ID. Call list_notes to verify available note IDs.`,
        );
      }

      let title = "Untitled note";
      try {
        const parsed = noteSchema.safeParse(JSON.parse(rawText));
        if (parsed.success) {
          title = parsed.data.title;
        }
      } catch {
        // Allow deleting even if the stored payload is corrupted JSON.
      }

      try {
        await env.NOTES.delete(noteKey(id));
      } catch {
        return toolError(
          `Unable to delete note "${id}" from storage right now. Please retry delete_note.`,
        );
      }

      return {
        content: [
          {
            type: "text",
            text: `Deleted note "${title}" (id: ${id}).`,
          },
        ],
        structuredContent: {
          deleted: true,
          id,
          title,
        },
      };
    },
  );

  return server;
}
