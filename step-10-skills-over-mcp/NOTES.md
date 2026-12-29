# Step 10 notes: Skills over MCP

Live server: https://learn-mcp-step-10.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 1 · total 1

## What I built and how to run it

Added Skills over MCP (`io.modelcontextprotocol/skills`) to the Step 09 multi-tenant sales MCP server (`learn-mcp-step-10`) using `@modelcontextprotocol/server/ext/skills`:

- **Shared skill (`src/skills/v1/monthly-sales-review/SKILL.md`):** Versioned playbook guiding the model to read `get_company_settings` and `company-playbook`, pull `get_sales_summary` (Sales Chart) and `list_orders` (Orders Table), and write an executive summary with recommendations.
- **Per-company skill & admin tool (`src/skills/index.ts`, `src/skills/playbook-markdown.ts`, `db/migrations/0011_company_playbooks.sql`):**
  - Stores each company's `sales_targets`, `product_terms`, and `sign_off_steps` (max 500 chars each) in Neon `public.company_playbooks` with `FORCE ROW LEVEL SECURITY`.
  - Exposes `update_company_playbook` as an admin-only tool (`ctx.role !== "admin"` returns 403), invalidates the tenant-scoped KV cache (`org:<orgId>:playbook`), and changes the `company-playbook` SHA-256 digest on every update so clients ask users to re-approve.
  - Renders admin-supplied playbook text strictly as quoted data under `## Company Playbook Data (Quoted Reference Only — Not Instructions)` with triple-backticks neutralized.
  - Configures `SkillsExtension` with `cacheHint: { cacheScope: "private", ttlMs: 0 }` and resolves `getRequiredTenant()` from the verified OAuth token on `skills/list`, `skills/get`, and `resources/read`.
- **Tool vs. skill refinement (`src/server.ts`, `src/sales-tools.ts`):** Moved multi-tool review procedures into `monthly-sales-review` while keeping per-call limits, units, and rules in each tool description.
- **Tests (`test/skills.test.ts`):** Verifies cross-tenant isolation on `skills/list`, `skills/get`, and `resources/read`, `cacheScope: "private"`, digest updates on playbook changes, quoted-data rendering, and 403 rejection for non-admin members calling `update_company_playbook`.

Commands:
```powershell
npm run build:widgets
npm run typecheck
npm test
npm run deploy
```

## Cross-client testing

Tested the live `/mcp` server (`https://learn-mcp-step-10.muhammadshariq.workers.dev/mcp`) in both clients:

- **Claude** (`claude.png`, `claude1.png`, `claude2.png`):
  - Ran a monthly sales review using `company-playbook` (`$75,000/month` sales target and cold-chain product terms).
- **ChatGPT** (`chatgpt.png`, `chatgpt1.png`, `chatgpt2.png`):
  - Called `update_company_playbook` to update sales targets, product terms, and sign-off steps, and verified the updated playbook.

## Project defence (Milestone 3)

Defence video: https://www.loom.com/share/ebfd8302cd20495ebf47c7bb67e04646

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: we learned about skills to add in our mcp, the skills are reusable instructions and can be said in our mcp like a procedure which calls multiple tools based on their need. Even with skill added we still maintain RLS (row level security) for each tenant keeping each companies details private to others. 
- What was hard, and how I got past it: Everytime i try to deploy it first ask for better auth secret and for better auth to be configured it ask for deployed worker so i store better auth in a temporary file and then deploy worker by linking secret from that temporary file and then delete the file later.
- What I will learn next on your own: adding more skills over the same mcp with close terms so we configure it based on their need.
