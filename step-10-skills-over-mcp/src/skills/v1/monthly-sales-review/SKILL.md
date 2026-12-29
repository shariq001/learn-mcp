---
name: monthly-sales-review
description: Prepare a monthly sales review for the active Stockroom company using sales summaries, order details, interactive widgets, and company targets. Use when the user asks for a monthly sales review, performance recap, revenue review, or executive summary.
---

# Monthly Sales Review

Follow this workflow whenever a user asks for a monthly sales review or a structured sales performance recap for their active company.

## 1. Check company context and playbook

1. Call `get_company_settings` to get the company's reporting `currency`, `fiscalYearStart` month, and `salesThreshold`.
2. If the `company-playbook` skill is available, load it so you can apply the company's sales targets, product terms, and sign-off steps.

## 2. Pull sales breakdowns (Sales Chart widget)

1. Call `get_sales_summary` with `groupBy: "month"` for the requested period (or the most recent 6–12 months if no range was given). This renders the interactive **Sales Chart** widget.
2. Call `get_sales_summary` with `groupBy: "product"` (and optionally `groupBy: "customer"`) to identify top-performing products and key accounts.

## 3. Drill down into recent or notable orders (Orders Table widget)

1. Call `list_orders` with the relevant `dateFrom` / `dateTo` window to inspect individual orders and render the interactive **Orders Table** widget.
2. Use `search_sales_policy` only if the user asks about discount, refund, or credit rules relevant to the review.
3. Do not call `open_order_form` or `create_order` during a review unless the user explicitly asks to place a new order.

## 4. Write the narrative summary and recommendations

Present a concise, executive-ready review in the company's configured currency:

- **Headline metrics**: Total revenue, order count, and units sold, compared against the company's `salesThreshold` and playbook targets.
- **Trends & drivers**: Month-over-month direction, top products, and notable customers.
- **Risks & anomalies**: Any months or orders below target, concentration risks, or unusual drops.
- **Recommendations**: 2–3 concrete next actions aligned with the company's playbook and sign-off steps.
