Live MCP URL: `https://learn-mcp-step-02.muhammadshariq.workers.dev/mcp`

# Step 02 Notes: `learn-mcp-step-02`

> **Done when:** All four notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) store data in a dedicated Workers KV namespace (`NOTES`), pass typecheck/build, and are chosen accurately by both Claude and ChatGPT against the live `/mcp` endpoint.

## What Was Built & Design Choices

- **Stateless remote MCP server on Cloudflare Workers (`learn-mcp-step-02`):** Built with `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server@2.4.0`), exposed at `/mcp`. Migrated this step to the `cf` CLI (`cf@1.1.0`, `cloudflare.config.ts`, `@cloudflare/vite-plugin@2.0.3`, `vite@8.4.2`) with `compatibilityDate: "2026-12-11"` and no `nodejs_compat`.
- **Dedicated KV persistence (`env.NOTES`):** Created a separate KV namespace `learn-mcp-step-02-notes` (ID: `f7ccd80304fa4562a2fd6cde976b100d`) so Step 01 (`learn-mcp-step-01`) remains untouched. Notes are stored under `note:<uuid>` with compact KV `metadata` (`title`, `accountName`, `category`, `updatedAt`) so `list_notes` returns summaries without reading every note body.
- **Four focused tools (`src/server.ts`):**
  - `list_notes` (`readOnlyHint: true`) — paginated summaries (`limit` 1–50, `category` enum filter, `cursor`).
  - `get_note` (`readOnlyHint: true`) — full note lookup by UUID.
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`) — validates bounded `title`, `content`, `category` enum, and optional `accountName`.
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`) — checks existence and deletes by UUID so hosts prompt before deleting.
- **Structured output, recoverable errors, and tool discovery:** Every tool returns `structuredContent` matching its Zod 4 `outputSchema` alongside a human-readable `content[].text` summary, returns `{ isError: true }` with actionable hints (for example, pointing to `list_notes` on missing IDs or bad cursors) instead of throwing, and sets `McpServer` `instructions` so clients route Stockroom account notes here instead of built-in memory.
- **Bad vs. good comparison:** Added an unregistered anti-pattern tool `do_note` in `src/bad-tool-example.ts` and documented why the separated, tightly typed design gets selected reliably in `tool-comparison.md`.

## Run & Verify

1. **Install dependencies:**
   ```powershell
   cd step-02-tool-design
   npm install
   ```
2. **Typecheck and generate Worker types:**
   ```powershell
   npm run typecheck
   ```
   Observed result: passed (`cf workers types && tsc`, exit code `0`, generated `.cloudflare/types/index.d.ts`).
3. **Production bundle build:**
   ```powershell
   npx vite build
   ```
   Observed result: passed (`115 modules transformed`, `.cloudflare/output/v1/workers/default/bundle/index.js`, exit code `0`).
4. **Local dev server:**
   ```powershell
   npm run dev
   ```
5. **Deploy to Cloudflare Workers:**
   ```powershell
   npm run deploy
   ```
   Observed live deployment: `https://learn-mcp-step-02.muhammadshariq.workers.dev/mcp` (Version ID `afeeaf4d-04df-49d4-863e-11e71e5d56a4`, `env.NOTES` bound to `f7ccd80304fa4562a2fd6cde976b100d`). Live `initialize`, `tools/list`, and `list_notes` calls all returned HTTP `200`.

## Client Verification & Screenshots

- **Claude (`claude.ai` / Claude Desktop):** Verified `create_note`, `list_notes`, `get_note`, and `delete_note` against the live `/mcp` URL (`claude.png`, plus `Claude_Create_Note.png`, `Claude_Create_Note2.png`, `Claude_List_Note.png`, `Claude_Get_Note.png`, `Claude_Delete_Note.png`).
- **ChatGPT (custom MCP server):** Verified `list_notes` (reading notes persisted from Claude), `create_note`, and `get_note` (`chatgpt.png`, `chatgpt_create_note.png`, `chatgpt_get_note.png`).

## Practice Questions (Ungraded)

<!-- Write your unassisted answers before opening the answers in README.md, e.g.:
Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D
-->

## Reflection

- **What I learned:** In this step learned about how model calls different tools based on their need and input schema. Also the tools are not based on the platform they run on mcp servers so once a tool is called on a platform and has stored some information like our create_note tool that same tool results can be accessed from another platform because they are not locally registered.
- **What was hard and how I got past it:** firstly i was totally confused about the notes concepts but then i dived deeper with AI about what these notes actually are so i get to know about them. Also initially the tools were not calling in the claude.ai and it was using built-in memory feature so i prompted AI to adhere strictly to input schemas of tool and their calling based on requirement and input and then the issue was solved. 
- **What I will learn next on my own:** I will learn how relatable tools differ and called separately by the model by the strict adherence of their input. Also how perfectly we can define tools so they are called when they are needed not every time. 
