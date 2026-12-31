-- Step 05, Migration 0002: First Normal Form (1NF).
-- Rule: Every cell holds a single atomic value (no comma-separated product lists),
-- and every row has a primary key.

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  product_category TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total NUMERIC(10, 2) NOT NULL CHECK (line_total > 0),
  PRIMARY KEY (org_id, order_id, product_name)
);

-- Copy already-atomic rows directly.
INSERT INTO staging.sales_1nf (
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  product_category,
  unit_price,
  quantity,
  line_total
)
SELECT
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  product_category,
  unit_price,
  quantity,
  line_total
FROM staging.flat_sales
WHERE product_name NOT LIKE '%,%';

-- Split the 3 multi-product rows into atomic one-product-per-row lines.
INSERT INTO staging.sales_1nf (
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city,
  product_name,
  product_category,
  unit_price,
  quantity,
  line_total
) VALUES
  ('demo-org', 'ORD-2025-005', '2025-02-14', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Basmati Rice 5kg', 'Pantry', 18.50, 10, 185.00),
  ('demo-org', 'ORD-2025-005', '2025-02-14', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Cooking Oil 2L', 'Pantry', 7.20, 10, 72.00),
  ('demo-org', 'ORD-2025-012', '2025-04-25', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Roasted Almonds 500g', 'Snacks', 12.00, 8, 96.00),
  ('demo-org', 'ORD-2025-012', '2025-04-25', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Spiced Cashews 500g', 'Snacks', 13.50, 8, 108.00),
  ('demo-org', 'ORD-2025-017', '2025-06-21', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Green Tea 100g', 'Beverages', 4.50, 15, 67.50),
  ('demo-org', 'ORD-2025-017', '2025-06-21', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Arabica Coffee 250g', 'Beverages', 8.90, 15, 133.50);
