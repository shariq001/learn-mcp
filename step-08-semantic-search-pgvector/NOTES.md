# Step 08 notes: Search by Meaning with pgvector: Answers That Cite or Abstain

Live server: https://learn-mcp-step-08.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 1 · total 1
Defence video: https://www.loom.com/share/c0a7a731d26d48e8a7c6622a9dd6791b

## What I built and how to run it

Extended the Step 07 multi-tenant sales MCP server (`learn-mcp-step-08`) with semantic search over company sales policies and product descriptions using **pgvector** on Neon and **`@cf/baai/bge-m3`** (1,024 dimensions) on Cloudflare Workers AI:

- **Schema & RLS (`db/migrations/0009_pgvector_policies.sql`, `db/migrations/0010_hnsw_index.sql`):** Enabled the `vector` extension, added `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`), added `description` and `description_embedding` to `products`, forced Row-Level Security (`USING` + `WITH CHECK` on `app.tenant_id`) with least-privilege `mcp_connector` grants, and created HNSW cosine indexes (`vector_cosine_ops`).
- **Embedder & seed (`src/embed.ts`, `src/policies-seed.ts`, `scripts/embed.ts`, `scripts/seed-org.ts`):** Added `embed()` using the `AI` binding (`@cf/baai/bge-m3`, failing loudly if any vector is not 1,024 finite numbers), a network-free `deterministicEmbed()` selected via `TEST_EMBEDDER=deterministic` for unit tests and CI (`remoteBindings: false`), and `npm run embed` using `WORKERS_AI_API_TOKEN` so `cf` CLI auth stays separate.
- **MCP tools (`src/policy-tools.ts`, `src/server.ts`):**
  - `search_sales_policy` (read-only): embeds the question, queries top 3 `policy_passages` inside `forTenant()`, cites `document` and `line`, or returns `abstained: true` below the similarity threshold.
  - `find_products` (read-only): searches `products.description_embedding` by cosine distance for the signed-in company.
  - `add_policy_document` (admin-only): splits a document into one passage per line, embeds via `env.AI`, and replaces the document atomically in one `forTenant()` transaction (`403` for `member`, validation error above 200 passages).
- **Eval & tests (`evals/retrieval.json`, `scripts/eval-retrieval.ts`, `test/retrieval.test.ts`, `.github/workflows/step-08-ci.yml`):** 12-question fixed retrieval eval (6 per company: 5 policy answers + 1 abstain) and 7 retrieval/RLS tests.

Commands:
```powershell
npm run db:migrate:all
npm run embed
npm run eval:retrieval
npm run typecheck
npm test
npm run deploy
```

## My decisions

- **Separate `WORKERS_AI_API_TOKEN` for local scripts:** Kept the Workers AI REST token in `.dev.vars` under `WORKERS_AI_API_TOKEN` instead of `CLOUDFLARE_API_TOKEN` so `cf` CLI deploys and resource commands are never affected.
- **Tuned threshold from `0.42` to `0.58` for `@cf/baai/bge-m3`:** On the first real-model `eval:retrieval` run, off-topic queries scored `0.4674` and `0.4811` while answerable queries scored `0.6919`–`0.8277`. Raising `DEFAULT_POLICY_THRESHOLD` to `0.58` cleanly separates both classes while keeping `DETERMINISTIC_TEST_THRESHOLD = 0.14` for CI.
- **Updated `scripts/seed-org.ts` for live orgs:** Extended the org seeder to copy `policy_documents` and `policy_passages` (supporting `--from company-b` as well as `demo-org`) so newly signed-up Better Auth organizations can be seeded with distinct company policies.

## Retrieval evaluation and threshold

- **Real model (`@cf/baai/bge-m3` + Neon pgvector, threshold `0.58`):**
  - Found in top 3: **10/10 (100.0%)** (`topSim` range `0.6919`–`0.8277`)
  - Correct abstentions: **2/2 (100.0%)** (`topSim` `0.4811` and `0.4674`, both `< 0.58`)
- **CI deterministic mode (`TEST_EMBEDDER=deterministic`, threshold `0.14`):**
  - Found in top 3: **10/10 (100.0%)**
  - Correct abstentions: **2/2 (100.0%)**
- **Verification:** `npm run typecheck` (0 errors) and all 5 Vitest files (29 tests total, including cross-tenant RLS isolation on `policy_passages`) passed.

## Cross-client testing

Tested the live `/mcp` server (`https://learn-mcp-step-08.muhammadshariq.workers.dev/mcp`) in both clients using two different companies:

- **Claude** (signed into **Company A**, `15%` max discount policy):
  - `claude2.png`: *"Can I give a 12% discount to a wholesale customer without getting manager approval?"* → Answered **yes**, citing `[discounts.md:1]` and `[discounts.md:2]`.
  - `claude.png`: *"What is our parental leave policy for warehouse staff?"* → Abstained (`search_sales_policy` returned `abstained: true`) and stated plainly the policies don't cover it.
  - `claude1.png`: *"Do we sell anything that needs refrigerated cold storage?"* → Returned `Whole Milk 1L` (`prod-008`) and `Cheddar Block 1kg` (`prod-003`).
- **ChatGPT** (signed into **Company B**, `10%` max discount policy):
  - `chatgpt2.png`: Same 12% discount question → Answered **no** (approval required), citing `discounts.md` Line 1 (`10%` limit).
  - `chatgpt.png`: Same parental leave question → Abstained (`Policy not found`).
  - `chatgpt1.png`: Same cold-storage product question → Returned `Whole Milk 1L` (`prod-008`) and `Cheddar Block 1kg` (`prod-003`).

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: we learned how mcp server can now searches the query through meanings, we didn't  created a new database we used pgvector, we turned sentences into vectors through embedding. 
- What was hard, and how I got past it: first prompt on cluade returned abstained as the data was not seeded so we seeded that once that occur and then tried again and it worked.
- What I will learn next on your own: How we can combine full text search with pg vectors. 
