# Step 11 notes: Per-User State with Durable Objects

Live server: https://learn-mcp-step-11.muhammadshariq.workers.dev/mcp
Route: On my own

## What I built and how to run it

Added per-user strongly consistent state using a `UserState` Durable Object (`learn-mcp-step-11`) while keeping the `/mcp` handler stateless (`createMcpHandler`):

- **`UserState` Durable Object (`src/user-state.ts`, `cloudflare.config.ts`, `src/index.ts`):**
  - Configured with `exports.durableObject({ storage: "sqlite" })` and bound as `USER_STATE`.
  - Named strictly from the verified token (`tenantObjectName(caller, "user", caller.userId)` → `org:<orgId>:user:<userId>`), never from tool input.
  - Holds the user's in-progress `draft_order` and a sliding-window `write_calls` rate-limit table in SQLite.
  - Schedules a 24-hour alarm (`alarm()`) to automatically clean up stale drafts.
- **Draft order tools (`src/draft-tools.ts`, `src/sales-tools.ts`):**
  - Added `add_to_draft`, `view_draft`, `clear_draft`, and `submit_draft`.
  - `submit_draft` validates the draft, saves the order to Neon via the shared `createOrderInNeon` helper, and clears the draft only after Neon succeeds.
- **Per-user rate limit (`enforceWriteRateLimit`):**
  - Enforces 20 write-tool calls per user per minute at the start of every write tool (`add_to_draft`, `clear_draft`, `submit_draft`, `create_order`, `update_company_settings`, `invite_member`, `remove_member`, `add_policy_document`, `update_company_playbook`) and returns a recoverable error telling the model how many seconds to wait.
- **Tests (`test/user-state.test.ts`):**
  - Verifies cross-tenant isolation for the same `userId` in different companies, draft order add/merge/view/clear, 25 truly simultaneous write calls (20 allowed, 5 blocked), recoverable rate-limit errors, and 24-hour alarm cleanup.

Commands:
```powershell
npm run build:widgets
npm run typecheck
npm test
npm run deploy
```

## Cross-client testing

Tested the live `/mcp` server (`https://learn-mcp-step-11.muhammadshariq.workers.dev/mcp`) in both clients:

- **Claude** (`claude.png`, `claude1.png`, `claude2.png`, `claude3.png`)
- **ChatGPT** (`chatgpt.png`, `chatgpt1.png`, `chatgpt2.png`, `chatgpt3.png`)

## Practice

Practice: <!-- Add your 15 answers here before opening the key, e.g. Practice: 1 A, 2 D, ... -->

## Reflection

- What I learned: we give each signedin user the Userstate like a mini database to check the number of tool calls per minute to ensure rate limit to avoid spam and secured the RLS as well with these Durable objects. user can generate and update drafts and abondoned drafts are auto deleted after 24 hours for cleaning purpose. 
- What was hard and how I got past it: No such thing felt hard in this step, but the same issue as in step 10 about the worker deployment so i used the temporary file trick. 
- What I will learn next on my own: I might go up with share drafts for a company, draft editing tools, and mcp UI for drafts to add interactivity.
