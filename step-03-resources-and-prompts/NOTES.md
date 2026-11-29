# Step 03 Notes: Resources, Prompts, and Notifications

## 1. Comprehensive Feature Review: Tool, Resource, or Prompt?

Below is an evaluation of every feature exposed by the server in Step 03, why it is classified as a tool, resource, or prompt, and whether any feature should move:

### A. `create_note` & `delete_note` (Tools)
- **Classification:** Tool (Model-Controlled, Mutating).
- **Why:** Both operations perform side effects (mutations) on persistent storage in Workers KV (`put` and `delete`). The AI model must decide when to create or delete notes based on conversational context and explicit user intent.
- **Should it move?** No. Mutating operations can never be resources (which are strictly read-only) or prompts (which only build message templates).

### B. `list_notes` & `get_note` (Tools)
- **Classification:** Tool (Model-Controlled, Read-Only).
- **Why:** These are dynamic, parameter-driven queries (`limit`, `cursor`, `id`) executed on-demand when the model determines it needs to search or retrieve specific account notes.
- **Should it move?** While `get_note` retrieves a specific note by ID (similar to reading a resource), having it as a tool allows the model to search and paginate dynamically without knowing the URI upfront. However, `get_note` and the `note://{id}` resource overlap in functionality (both read a note by ID). In a pure resource-centric design, an agent can read `note://{id}` directly via `resources/read`. Keeping `get_note` as a tool gives the model explicit fallback inspection capabilities.

### C. `note://{id}` Resource Template (Resource)
- **Classification:** Resource (Host/User-Controlled, Read-Only).
- **Why:** Represents static/reference data identified by a fixed URI (`note://{id}`) that the user or host application can browse and attach directly to context without relying on the model to invoke a tool.
- **Should it move?** No. Exposing notes as resources enables host applications and UI resource pickers to present notes as browsable files.

### D. `summarize_notes` (Prompt)
- **Classification:** Prompt (User-Controlled).
- **Why:** A parameterized message template surfaced via client menu items/slash commands for users wanting a quick summary.
- **Should it move?** Prompts are legacy UX elements. As discussed, complex reusable workflows should eventually move to **Skills over MCP (Step 10)** where the agent dynamically loads procedures (`skill://`) rather than relying on static client menus.

---

## 2. Prompts Today vs. Skills over MCP (Step 10)
- **Who picks it:** Prompts are **user-controlled** (selected manually from a client UI menu). Skills are **model/agent-controlled** (loaded dynamically by the AI agent when it determines a procedure is needed).
- **When it loads:** Prompts are registered upfront and presented as static text templates. Skills are loaded on demand at runtime (`skill://` resources) as the agent traverses complex multi-step workflows.
- **Why skills work better across clients:** Client support for prompt menus varies widely across chat interfaces and developer clients. In contrast, Skills over MCP rely on standard resource reading (`resources/read`), making them fully portable and robust across any MCP-compatible host.

---

## 3. Resource List-Changed Notifications & Stateless HTTP
When a note is created or deleted, `server.sendResourceListChanged()` is called.
- **Why notifications only reach clients with an open stream:** In Cloudflare Workers with stateless HTTP transport (`legacy: "stateless"`), each HTTP request runs in an isolated invocation. Notifications can only be pushed down if the client has established an active streaming connection (such as an event stream or subscription channel) to that specific handler session.
- **Why this is fine for this step:** Standard HTTP clients (like claude.ai or Claude Desktop during standard request-response flows) fetch resource lists on-demand (`resources/list`), so notifications act as a protocol-compliant hook for streaming clients while stateless request-response works seamlessly for all other interactions.
