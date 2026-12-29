-- Step 05, Migration 0003: Second Normal Form (2NF).
-- Rule: Every non-key column must depend on the WHOLE composite key
-- (org_id, order_id, product_name), not just part of it.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  org_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  product_category TEXT NOT NULL,
  catalog_price NUMERIC(10, 2) NOT NULL CHECK (catalog_price > 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (org_id, order_id, product_name),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

INSERT INTO staging.orders_2nf (
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city
)
SELECT DISTINCT
  org_id,
  order_id,
  order_date,
  customer_name,
  customer_email,
  customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf (
  org_id,
  product_name,
  product_category,
  catalog_price
)
SELECT DISTINCT
  org_id,
  product_name,
  product_category,
  unit_price
FROM staging.sales_1nf;

INSERT INTO staging.order_items_2nf (
  org_id,
  order_id,
  product_name,
  quantity,
  unit_price
)
SELECT
  org_id,
  order_id,
  product_name,
  quantity,
  unit_price
FROM staging.sales_1nf;
