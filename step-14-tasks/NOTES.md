Live MCP URL: https://learn-mcp-step-14.shariqfazal123.workers.dev/mcp

## What was built
- MCP Tasks extension handlers (`tasks/get`, `tasks/result`, `tasks/cancel`, `tasks/list`, `tasks/update`, and task-augmented `tools/call` for `generate_sales_report`) in `src/tasks.ts` and `src/index.ts`, backed by `SalesReportWorkflow` (`learn-mcp-step-14-sales-report`).
- Progress reporting, cancellation (`instance.terminate()`), and `input_required` elicitation in `src/sales-report-workflow.ts` (`db/migrations/0016_sales_reports_tasks.sql`) for reports spanning more than 1 year (`> 366` days), with runtime D1 membership re-checks when `tasks/update` arrives.
- `TaskStatus` React widget (`widgets/src/task-status.tsx`, `ui://stockroom/task-status.html`) showing live task progress and the finished report, plus Step 13 fallback tools (`start_sales_report`, `get_report_status`, `approve_report`) in `src/report-tools.ts`.
- Deployed on `second-account` (`learn-mcp-step-14`) with its own D1 (`learn-mcp-step-14-auth`), KV (`learn-mcp-step-14-notes`), Hyperdrive (`learn-mcp-step-14-hyperdrive`), Queues, and `step-14` Neon branch.

## Client support
- Claude (claude.ai / Claude Desktop / Claude Code): Tasks (`io.modelcontextprotocol/tasks`) GA for Pro/Max/Ultra; fallback tools also available.
- ChatGPT (custom MCP server): Check [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) — fallback `start_sales_report` and `get_report_status` tools work if Tasks is not yet supported.

## Practice questions
Practice: 

## Reflection
- What I learned: Instead of forcing every client to learn custom tools, MCP Tasks gives a standard way to start a long job, check progress, pause to ask the user a question, cancel and fetch the final answer.
- What was hard and how I got past it: no such thing was hard in this step the step was easy to be done. 
- What I will learn next on my own: To add a cancel and confirm button during the task
