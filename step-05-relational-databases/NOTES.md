# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.muhammadshariq.workers.dev/mcp
Route: On my own
Hours: at home 1 · total 1

## What I built and how to run it

Replaced Workers KV notes with Neon Postgres (`pg`) as the business database while keeping Cloudflare D1 for Better Auth. Added numbered SQL migrations (`0001_flat_sales.sql` through `0004_3nf.sql`), a migration runner (`npm run db:migrate`), a company seed script (`npm run db:seed -- --org <orgId>`), three read-only fixed-SQL tools (`describe_schema`, `answer_business_question`, `compare_designs`), and real-database tests in `test/sales-tools.test.ts`.

## My decisions

*(Add any choices you made, or anything you changed or fixed, and why.)*

## Normalization Walkthrough (Flat Spreadsheet -> 3NF)

Starting from `staging.flat_sales` (34 rows, 1 year of Stockroom sales for `demo-org`), we normalized the schema one form at a time:

### 1. First Normal Form (1NF) — `db/migrations/0002_1nf.sql`
* **Rule:** Every cell must hold a single atomic value (no repeating groups or comma-separated lists), and every row must have a primary key.
* **What broke it:** `staging.flat_sales.product_name` held comma-separated product lists in 3 rows (`ORD-2025-005`, `ORD-2025-012`, `ORD-2025-017`), and `unit_price` / `line_total` were combined sums on those rows.
* **Fix:** Created `staging.sales_1nf` with `PRIMARY KEY (org_id, order_id, product_name)`, splitting each multi-product row into atomic one-product-per-row lines with individual `unit_price`, `quantity`, and `line_total` values.

### 2. Second Normal Form (2NF) — `db/migrations/0003_2nf.sql`
* **Rule:** Must be in 1NF, and every non-key column in a table with a composite key must depend on the **whole** primary key `(org_id, order_id, product_name)`, not only part of it.
* **What broke it:**
  * `order_date`, `customer_name`, `customer_email`, and `customer_city` depended only on `(org_id, order_id)`.
  * `product_category` and catalog `unit_price` depended only on `(org_id, product_name)`.
* **Fix:** Split `staging.sales_1nf` into `staging.orders_2nf` (`PK (org_id, order_id)`), `staging.products_2nf` (`PK (org_id, product_name)`), and `staging.order_items_2nf` (`PK (org_id, order_id, product_name)` with composite foreign keys including `org_id`).

### 3. Third Normal Form (3NF) — `db/migrations/0004_3nf.sql`
* **Rule:** Must be in 2NF, and no non-key column may depend on another non-key column (no transitive dependencies). Each fact is stored once, in the table it describes.
* **What broke it:**
  * In `staging.orders_2nf`, `customer_name` and `customer_city` depended on `customer_email` (a non-key column), not directly on `order_id`.
  * In `staging.products_2nf`, product categories were repeated text strings rather than referencing a `categories` table.
* **Fix:** Created the five `public` tables—`customers`, `categories`, `products`, `orders`, and `order_items`—with `org_id` in **every primary key and every foreign key** (so no row can ever reference another company's row), plus `NOT NULL`, `CHECK`, and `UNIQUE` constraints.
* **Copy on purpose:** `order_items.unit_price` intentionally breaks 3NF by storing a snapshot of the sale price at the time of the order, so updating `products.catalog_price` later never alters historical invoices.

---

## Entity-Relationship Diagram (3NF)

```mermaid
erDiagram
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text city
    }
    categories {
        text org_id PK
        text category_id PK
        text name UK
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text name UK
        numeric catalog_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK,FK
        text product_id PK,FK
        integer quantity
        numeric unit_price
    }

    customers ||--o{ orders : "places (org_id, customer_id)"
    categories ||--o{ products : "groups (org_id, category_id)"
    orders ||--o{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "sold in (org_id, product_id)"
```

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned: I learned that in this step we shifted our KV notes to Postgre Database but the authentication still belongs to D1 of Cloudflare database. We normalized our table in order to avoid with anomalies. Putting org_id in every primary and foreign key prevents one company from ever pointing to another's data, and using fixed, parameterized SQL means the AI can answer business questions accurately without ever writing or running arbitrary SQL.
- What was hard, and how I got past it: This step itself was not that much hard so nothing to state here.
- What I will learn next on my own: how much can we organize our database for different kinda things.
