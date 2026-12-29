Live MCP URL: `https://learn-mcp-step-12.shariqfazal123.workers.dev/mcp`

# Step 12: Background Work with Queues — Notes

## What Was Built

- **Queues & DLQ (`cloudflare.config.ts`):**
  - Producer binding `ORDER_IMPORTS_QUEUE` → `learn-mcp-step-12-order-imports`
  - Consumer trigger for `learn-mcp-step-12-order-imports` (`maxBatchSize: 10`, `maxBatchTimeout: 5`, `maxRetries: 3`, `retryDelay: 10`, `maxConcurrency: 2`, `deadLetterQueue: "learn-mcp-step-12-order-imports-dlq"`)
  - Consumer trigger for `learn-mcp-step-12-order-imports-dlq` (`maxBatchSize: 10`, `maxBatchTimeout: 5`, `maxRetries: 1`)
- **Database Migration (`db/migrations/0012_order_imports.sql`):**
  - Added `public.imports` and `public.import_rows` with forced Row-Level Security (`tenant_isolation` policy on `org_id`) and `mcp_connector` grants.
- **MCP Tools (`src/import-tools.ts`, `src/import-schema.ts`):**
  - `bulk_import_orders`: Admin-only tool that validates CSV header (`customer_email,product_name,quantity,order_date`) and size limits (100 KB / 1,000 rows), inserts an `imports` row in Neon, enqueues batches of 50 rows wrapped in `TenantEnvelope` (`orgId`, `userId`, `requestId`), and returns `importId` immediately.
  - `get_import_status`: Returns progress (`totalRows`, `rowsSucceeded`, `rowsFailed`, `rowsPending`, `finished`) and up to 20 sample failed row reasons for the caller's own imports.
- **Queue & DLQ Consumers (`src/import-consumer.ts`, `src/index.ts`):**
  - Re-checks live D1 membership and `admin`/`owner` role before touching business data; marks the import `refused` if the caller was removed or demoted.
  - Inserts valid orders idempotently using deterministic `order_id = imp-<importId>-r<rowNumber>` and `ON CONFLICT DO NOTHING`.
  - Records row-level validation/lookup errors in `import_rows` without retrying permanent bad data; retries only transient infrastructure errors.
  - DLQ consumer marks rows from exhausted batches as `failed` so imports finish instead of staying pending.

## Looking Ahead: MCP File Uploads Extension

Right now `bulk_import_orders` accepts CSV text directly in the tool arguments, so it passes through the model's context and is capped at 100 KB / 1,000 rows. Once MCP clients support the File Uploads extension, `bulk_import_orders` can return a pre-signed upload URL to Cloudflare R2 under an `org:<orgId>:` key so the client uploads large CSVs directly over HTTPS, and the queue consumer streams the object from R2 in batches without the bytes ever entering the model's context.

## Verification

- `npm run typecheck`: passed
- `npm test`: 9 test files, 45 / 45 tests passed
- Tested in Claude (`claude.png`) and ChatGPT (`chatgpt.png`) with 2 valid rows and 4 deliberately bad rows (`status: "completed_with_errors"`, `rowsSucceeded: 2`, `rowsFailed: 4`)

## Reflection

- **What I learned:** in this step we created queues so one part of the worker sends the work in queue and other processes it later. Queues can deliver the same message more than once. By building each order's ID from and using ON CONFLICT DO NOTHING, a retried message never creates a duplicate order.
- **What was hard and how I got past it:** i hit Cloudflare and neon limits at the same time so the stress part was migration of things to the new credentials.
- **What I will learn next on my own:** I will test multi batch imports and check the work is actually dividing in batches so to avoid direct load.
