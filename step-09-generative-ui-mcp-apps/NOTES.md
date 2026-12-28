# Step 09 notes: Generative UI with MCP Apps

Live server: https://learn-mcp-step-09.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 1 · total 1

## What I built and how to run it

Added interactive React widgets (MCP Apps) to the Step 08 multi-tenant sales MCP server (`learn-mcp-step-09`) using only the standard `@modelcontextprotocol/ext-apps` APIs so the same server works in both Claude and ChatGPT:

- **Self-contained widget build (`scripts/build-widgets.ts`, `widgets/`):** Uses Vite + `@vitejs/plugin-react` + `vite-plugin-singlefile` (`npm run build:widgets`) to compile each React widget into a single self-contained HTML bundle in `src/widgets/generated/` with no external CDN script or stylesheet dependencies.
- **UI resources & payload budgeting (`src/widgets/index.ts`, `src/server.ts`):** Registers three `ui://` resources with `registerAppResource` and `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`):
  - `ui://stockroom/orders-table.html` (`OrdersTable`, `widgets/src/orders-table.tsx`) — linked to `list_orders`; supports client-side search/sort, payload budgeting via `fitOrdersPayload` (capped at 120,000 characters), and **Next page** pagination via `app.callServerTool`.
  - `ui://stockroom/sales-chart.html` (`SalesChart`, `widgets/src/sales-chart.tsx`) — linked to `get_sales_summary`; renders a theme-aware bar chart with a Month / Product / Customer switcher that calls `get_sales_summary` via `app.callServerTool`.
  - `ui://stockroom/order-form.html` (`OrderForm`, `widgets/src/order-form.tsx`) — linked to `open_order_form` and `create_order`; lets users enter customer ID, date, and line items and submit `create_order` directly through the host via `app.callServerTool`, with a button to send a summary back to chat via `app.sendMessage`.
- **Host theming & safety (`widgets/src/use-mcp-app.ts`, `widgets/src/styles.css`):** Uses `useApp`, `useHostStyleVariables`, `useHostFonts`, and `useDocumentTheme` for light/dark mode support, honors `safeAreaInsets`, and renders all untrusted customer/order text as React text nodes (never `innerHTML`).
- **Tests (`test/widgets.test.ts`):** Verifies `tools/list` `_meta.ui` resource links, `resources/list` and `resources/read` self-contained HTML output with `text/html;profile=mcp-app`, no `orgId` tool inputs, and `fitOrdersPayload` truncation.

Commands:
```powershell
npm run build:widgets
npm run typecheck
npm test -- test/widgets.test.ts test/auth-and-isolation.test.ts
npm run deploy
```

## My decisions

- **Single-file Vite bundles imported via `?raw`:** Bundled React and `@modelcontextprotocol/ext-apps/react` into self-contained HTML files with `vite-plugin-singlefile` instead of loading from a CDN so the host iframe CSP never blocks scripts.
- **Standard `@modelcontextprotocol/ext-apps` APIs only:** Avoided client-specific APIs (such as `window.openai`) and used `registerAppTool`, `registerAppResource`, `useApp`, `useHostStyleVariables`, and `app.callServerTool` so the same widgets render in both Claude and ChatGPT.
- **Added `open_order_form` alongside `create_order`:** Kept `create_order` as the transactional write tool (callable by both the model and the widget) while adding `open_order_form` so the model can open the interactive `OrderForm` widget even when the user has not provided all IDs and quantities in chat yet.
- **Payload cap (`fitOrdersPayload`):** Capped `list_orders` payloads at 120,000 characters and exposed a `truncated` count so large order lists never hit host tool-result truncation.

## Cross-client testing

Tested the live `/mcp` server (`https://learn-mcp-step-09.muhammadshariq.workers.dev/mcp`) in both clients across two separate organizations:

- **Claude** (signed into `Org: bd5a832d-170f-40d6-ba89-f4741f477fc4`):
  - `claude2.png` (`list_orders` → `OrdersTable`): Rendered the interactive Orders table (`Showing 3 of 3 loaded orders`), filter input, and `Highest total` sort.
  - `claude.png` (`get_sales_summary` → `SalesChart`): Rendered the Sales Summary bar chart (`Grouped by month • 33 orders • 1320 units • $9545.20`) with the Month / Product / Customer switcher.
  - `claude1.png` (`open_order_form` → `OrderForm`): Rendered the New Order form with customer ID, order date, line items, `+ Add item`, and `Create order` calling `create_order` through the host.
- **ChatGPT** (signed into `Org: d28f1cfe-3cc4-4ded-b158-3abdc20a2d1b`):
  - `chatgpt2.png` (`list_orders` → `OrdersTable`): Rendered the interactive Orders table (`Showing 10 of 10 loaded orders`) sorted by `Newest first`.
  - `chatgpt.png` (`get_sales_summary` → `SalesChart`): Rendered the Sales Summary bar chart and switched to **Customer** (`Grouped by customer • 33 orders • 1320 units • $9545.20`) via `app.callServerTool`.
  - `chatgpt1.png` (`open_order_form` → `OrderForm`): Rendered the New Order form scoped to `Org: d28f1cfe-3cc4-4ded-b158-3abdc20a2d1b`.

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: we added up the UI for the chat to our MCP, including the interactive table, form, and chart, and bundeled up them into a single html file all the react widgets. 
- What was hard, and how I got past it: In this step there was no such thing as hard but the thing is i always forget where to get which id like kv or d1 id so i always ask ai again and again to provide me commands and step for setting up those id's in secret files. 
- What I will learn next on my own: more interactive ui for chat if possible, and more advancement in current mcp ui widgets like searchable picker in form so we don't have to manually type customer id and product id.
