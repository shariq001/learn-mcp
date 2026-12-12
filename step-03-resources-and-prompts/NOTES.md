Live MCP URL: `https://learn-mcp-step-03.muhammadshariq.workers.dev/mcp`

# Step 03 Notes: `learn-mcp-step-03`

> **Done when:** Notes are exposed as `note://{id}` resources (`resources/list`, `resources/read`, and `notifications/resources/list_changed`), the `summarize_notes` prompt works with an optional `tag` argument, and the live `/mcp` server is verified in Claude, ChatGPT, and/or the MCP Inspector.

## What Was Built

- **Dedicated Step 03 Worker & KV store:** Copied Step 02 into `step-03-resources-and-prompts/`, renamed the Worker and package to `learn-mcp-step-03` (`compatibilityDate: "2026-12-11"`), and bound a separate KV namespace `learn-mcp-step-03-notes` (`cc13ec8b00e749fda9c09ef9f0b46e98`).
- **Notes as Resources (`note://{id}`):** Registered `ResourceTemplate("note://{id}", { list })` in `src/server.ts` so `resources/list` enumerates saved notes and `resources/read` returns plain-text note details (throwing `ResourceNotFoundError` for invalid or missing IDs). Existing tools (`list_notes`, `get_note`, `create_note`, `delete_note`) remain intact.
- **List-Changed Notifications:** Wired `handler.notify.resourcesChanged()` from `src/index.ts` into `create_note` and `delete_note` so open `subscriptions/listen` streams on the same handler receive `notifications/resources/list_changed` when notes are added or removed.
- **One Prompt (`summarize_notes`):** Registered `summarize_notes` with an optional string `tag` argument (`z.object(...)`) returning user-role messages instructing the model to inspect attached `note://{id}` resources and call `list_notes` / `get_note` to summarize Stockroom notes.

## Why MCP Prompts Are Rarely Used Today vs. Skills Over MCP (Step 10)

MCP prompts are still part of the specification (not deprecated), yet few production servers rely on them today. In practice, reusable know-how has shifted to **Skills over MCP** (`io.modelcontextprotocol/skills`, covered in Step 10):

| Dimension | MCP Prompts (Step 3) | Skills over MCP (Step 10) |
| :--- | :--- | :--- |
| **Who picks it** | **The user** must remember it exists and pick it manually (often from a slash menu) and supply arguments. | **The model** selects and loads the relevant skill automatically when the user's request matches it. |
| **When it loads** | Only when a human explicitly triggers the prompt template, inserting static/parameterized messages into the chat. | **Progressive disclosure:** only lightweight skill metadata is visible upfront; the full instructions and supporting files are fetched on demand via `skill://` (`resources/read`) only when needed. |
| **Why skills work better across clients** | Client support for prompt slash menus and argument forms varies across hosts, and prompts only start a conversation rather than guiding multi-step tool use mid-task. | Skills live alongside your tools on the server, guide the model on *how* to combine tools reliably regardless of how the user phrased the request, support per-company tailoring (`cacheScope: "private"`), and carry explicit approval/trust boundaries. |

## Server Review: Tool, Resource, or Prompt?

Every feature currently registered in [src/server.ts](src/server.ts) was reviewed against who controls it (model vs. app/user vs. user) and whether it has side effects:

| Feature | Current Primitive | Why It Fits | Should Anything Move? |
| :--- | :--- | :--- | :--- |
| **`list_notes`** | **Tool** (`readOnlyHint: true`) | The **model** decides when to search/browse notes and chooses dynamic filter/pagination parameters (`category`, `limit`, `cursor`). Resources do not support model-chosen query parameters. | **Keep as a tool.** |
| **`get_note`** | **Tool** (`readOnlyHint: true`) | Lets the **model** read a full note by UUID after `list_notes`, and guarantees cross-client portability in hosts that do not surface `resources/read` to users. | **Keep as a tool** alongside the `note://{id}` resource so both model-driven and user-attached reads work everywhere. |
| **`create_note`** | **Tool** (`destructiveHint: false`) | Writes a new note to Workers KV and emits `notifications/resources/list_changed`. Only tools may mutate state. | **Keep as a tool.** |
| **`delete_note`** | **Tool** (`destructiveHint: true`) | Permanently removes a note from KV and advertises `destructiveHint: true` so clients can ask before deleting. | **Keep as a tool** (add user confirmation/elicitation in Step 16). |
| **`notes` (`note://{id}`)** | **Resource** (`ResourceTemplate`) | Read-only account notes with stable URIs that the **app or sales rep** can browse (`resources/list`) and intentionally attach to a chat (`resources/read`) with zero side effects. | **Keep as a resource.** As note volume grows, keep `resources/list` bounded/paginated while letting `note://{id}` resolve any note UUID; in Step 4+, scope both `list` and `read` by authenticated user/tenant. |
| **`summarize_notes`** | **Prompt** (optional `tag`) | A repeatable user-triggered workflow ("summarize my notes") with a string argument (`tag`) that returns instructions without mutating state. | **Move to a Skill over MCP in Step 10.** In production, serving this playbook as a `skill://` resource lets the model load it automatically when a rep asks for a summary, instead of relying on the user to pick a slash prompt. |

## Client Verification

- **MCP Inspector (`https://learn-mcp-step-03.muhammadshariq.workers.dev/mcp`):** Verified both `resources` (`note://{id}` template, `resources/list`, `resources/read` — saved in `inspector.png`) and `prompts` (`summarize_notes` with optional `tag` via `prompts/get`).
- **claude.ai (free plan):** Shows tools and surfaces `Summarize Account Notes` (the `summarize_notes` prompt) in the connector/plugins menu (`claude.png` shows the prompt executed and summarizing the Karachi Foods note via `list_notes` and `get_note`), while the `+` attachment menu does not currently show `note://{id}` resources on this plan/UI.
- **chatgpt.com (free plan, custom MCP connector):** Exposes the four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note` — `chatgpt.png` shows retrieving both saved Stockroom notes and reading the Karachi Foods note), and does not currently show MCP resources (`note://{id}`) or prompts (`summarize_notes`) in the UI—which is why keeping `list_notes` and `get_note` as tools keeps the server portable across clients.

## Practice Questions (Ungraded)

<!-- Write your unassisted answers before opening the answers in README.md, e.g.:
Practice: 1 D, 2 A, 3 B, ...
-->

## Reflection

- **What I learned:** In this step I learned that resources are the notes with URI means they have now the address which the app and user can choose to nview the notes directly rather than calling the tool again and again. Prompts are the template messages that can be used again and again and user don't have to type the same prompt again and again, just like the summary notes prompt. MCP servers now are preferred with skills rather than prompts because skills can be called based on the need automatically by the app and they live on servers while prompts needed to be called manually by the user.
- **What was hard and how I got past it:** the bit difficult thing was to verify the resources and prompts in both platforms so i used local inspector with my own mcp live url instead of local mcp url to test those resources and prompts features of this step.
- **What I will learn next on my own:** How much diversification can we go with resources and prompts and how much can we make them specific.
