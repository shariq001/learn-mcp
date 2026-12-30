-- Step 05, Migration 0004: Third Normal Form (3NF).
-- Rule: No non-key column may depend on another non-key column (no transitive dependencies).
-- Every table carries org_id in its PRIMARY KEY and in every FOREIGN KEY so no row
-- can ever point at another company's row.
-- Note: order_items.unit_price is kept as a copy on purpose so historical sale prices
-- remain accurate if products.catalog_price changes later.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL CHECK (position('@' IN email) > 1),
  city TEXT NOT NULL CHECK (length(trim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  catalog_price NUMERIC(10, 2) NOT NULL CHECK (catalog_price > 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- Populate customers with deterministic IDs per org.
INSERT INTO public.customers (org_id, customer_id, name, email, city)
SELECT
  org_id,
  'cust-' || lpad(row_number() OVER (PARTITION BY org_id ORDER BY customer_email)::text, 3, '0'),
  customer_name,
  customer_email,
  customer_city
FROM (
  SELECT DISTINCT org_id, customer_name, customer_email, customer_city
  FROM staging.orders_2nf
) c;

-- Populate categories with deterministic IDs per org.
INSERT INTO public.categories (org_id, category_id, name)
SELECT
  org_id,
  'cat-' || lpad(row_number() OVER (PARTITION BY org_id ORDER BY product_category)::text, 3, '0'),
  product_category
FROM (
  SELECT DISTINCT org_id, product_category
  FROM staging.products_2nf
) cat;

-- Populate products linked to categories.
INSERT INTO public.products (org_id, product_id, category_id, name, catalog_price)
SELECT
  p.org_id,
  'prod-' || lpad(row_number() OVER (PARTITION BY p.org_id ORDER BY p.product_name)::text, 3, '0'),
  c.category_id,
  p.product_name,
  p.catalog_price
FROM staging.products_2nf p
JOIN public.categories c
  ON c.org_id = p.org_id AND c.name = p.product_category;

-- Populate orders linked to customers.
INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
SELECT
  o.org_id,
  o.order_id,
  c.customer_id,
  o.order_date
FROM staging.orders_2nf o
JOIN public.customers c
  ON c.org_id = o.org_id AND c.email = o.customer_email;

-- Populate order_items linked to orders and products, keeping unit_price as a copy on purpose.
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
  oi.org_id,
  oi.order_id,
  p.product_id,
  oi.quantity,
  oi.unit_price
FROM staging.order_items_2nf oi
JOIN public.products p
  ON p.org_id = oi.org_id AND p.name = oi.product_name;
