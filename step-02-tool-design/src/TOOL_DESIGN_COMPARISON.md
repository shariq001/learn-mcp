# Tool Design Comparison: `get_note` vs `doStuff`

To understand why tool design is effectively prompt engineering, compare our well-designed `get_note` tool with the anti-pattern `doStuff` (`src/bad-tool.ts`).

---

### Side-by-Side Comparison

| Aspect | Bad Design (`doStuff`) | Good Design (`get_note`) |
|---|---|---|
| **Name** | `doStuff` (Vague, action-free) | `get_note` (Precise, noun-verb) |
| **Description** | None | Explains purpose, when to use, and when to call `list_notes` instead |
| **Input Schema** | `query: z.string()` (Accepts any arbitrary string) | `id: noteIdSchema` (Strict regex matching `\d{13}-[0-9a-f]{8}`) |
| **Annotations** | Absent (Host assumes worst case) | `readOnlyHint: true`, `title: "Get note"` |
| **Error Handling** | Crashes or returns opaque exceptions | Returns actionable text hint: `"No note with id X. Call list_notes..."` |

---

### Why the Good Version Gets Called Correctly More Often

1. **The Model Reads Descriptions as Instructions:**
   Claude relies entirely on the tool's name and description to decide whether it matches the user's intent. 
   - With `doStuff`, Claude has no idea if it retrieves a note, deletes a user, or sends an email. It will either hesitate or guess incorrectly.
   - With `get_note`, Claude instantly knows it reads a note and understands the exact format of the ID required.

2. **Strict Schemas Prevent Invalid Round-Trips:**
   If a user asks Claude to view a note, but gives a vague phrase instead of an ID:
   - The bad schema (`z.string()`) accepts the bad input blindly, causing an upstream KV miss or database error.
   - The good schema (`noteIdSchema`) ensures argument validation happens upfront with a clear error message, keeping the conversation recoverable.

3. **Context Window Economics:**
   When an MCP server exposes dozens of tools, ambiguous names and bloated schemas flood Claude's context window with noise, degrading reasoning performance across every turn. Clean, concise, well-scoped schemas keep token costs low and precision high.
