# Tool Design Comparison: Bad vs. Good Notes Tools

This comparison contrasts the deliberately badly designed [`do_note`](src/bad-tool-example.ts) tool with the production notes toolset ([`list_notes`, `get_note`, `create_note`, `delete_note`](src/server.ts)).

## Side-by-Side Comparison

| Dimension | Bad (`do_note` in `src/bad-tool-example.ts`) | Good (`src/server.ts`) | Why the good version wins |
|---|---|---|---|
| **Tool name** | `do_note` | `list_notes`, `get_note`, `create_note`, `delete_note` | Hosts that load tools on demand search tool names for words from the user's request. Specific verbs (`list`, `get`, `create`, `delete`) match user intent immediately. |
| **Description** | Omitted | Clear contract + disambiguation ("Do not use this to...") | The model never reads your TypeScript code—descriptions are the prompt it uses to choose a tool. Saying what a tool does *and doesn't* do prevents wrong calls. |
| **Granularity** | One mega-tool taking `action` | One tool per action (read vs. write split) | Separate tools let each operation have its own tight schema and annotations, and satisfy Anthropic Directory read/write separation rules. |
| **Input schema** | Optional, undescribed `z.string()` fields | Required fields, `z.enum(...)`, `.uuid()`, `.min()`/`.max()`, `.describe()` | Tight constraints catch bad calls early, tell the model valid categories (`account`, `follow_up`, `pricing`, `general`), and explain defaults. |
| **Annotations** | None | `readOnlyHint: true` on reads; `destructiveHint: true` on `delete_note` | Hosts can safely auto-approve `list_notes` and `get_note` while prompting the user before `delete_note` permanently removes data. |
| **Return value** | Bare `"ok"` / `"done"` or raw JSON string | Short text summary + typed `structuredContent` (`outputSchema`) | Returning the created `id` and `title` lets the model chain follow-up calls (`get_note`, `delete_note`) without guessing. |
| **Error handling** | Throws `Error` or returns `{"error":"ERR_404"}` without `isError` | `isError: true` with an actionable hint | Telling the model *"Note X was not found. Call list_notes to see existing note IDs"* turns a dead end into recovery instead of a hallucinated server outage. |

## Why the Good Version Gets Called Correctly More Often

1. **Tool discovery and selection:** When a sales rep says *"Save a note that Ali at Karachi Foods wants a price list on Friday"*, the model sees `create_note` with a clear description mentioning sales/account notes and customer follow-ups, whereas `do_note` gives zero clue whether it creates, reads, or deletes.
2. **Valid arguments on the first try:** Because `create_note` requires `title` and `content`, constrains `category` to an enum, and documents `accountName`, the model passes structured fields directly instead of guessing what `action` (`"add"` vs `"create"` vs `"new"`) or `data` string format `do_note` expects.
3. **Reliable multi-step chains:** `list_notes` returns compact summaries with UUIDs (not full bodies that bloat context), and `create_note` echoes the new UUID—so follow-up calls to `get_note` or `delete_note` succeed cleanly without extra guessing.
