-- Step 05, Migration 0001: Unnormalized flat sales spreadsheet in staging.flat_sales.
-- Intentionally repeats customer and product details on every row and includes
-- a few multi-product cells so we can demonstrate anomalies and normalize 1NF -> 3NF.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  product_category TEXT NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  line_total NUMERIC(10, 2) NOT NULL
);

INSERT INTO staging.flat_sales (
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
  -- January 2025
  ('demo-org', 'ORD-2025-001', '2025-01-08', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Pantry', 18.50, 20, 370.00),
  ('demo-org', 'ORD-2025-001', '2025-01-08', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 2L', 'Pantry', 7.20, 30, 216.00),
  ('demo-org', 'ORD-2025-002', '2025-01-19', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Green Tea 100g', 'Beverages', 4.50, 40, 180.00),
  ('demo-org', 'ORD-2025-003', '2025-01-27', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Roasted Almonds 500g', 'Snacks', 12.00, 15, 180.00),

  -- February 2025
  ('demo-org', 'ORD-2025-004', '2025-02-05', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Whole Milk 1L', 'Dairy', 2.10, 100, 210.00),
  ('demo-org', 'ORD-2025-005', '2025-02-14', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Basmati Rice 5kg, Cooking Oil 2L', 'Pantry', 25.70, 10, 257.00),
  ('demo-org', 'ORD-2025-006', '2025-02-23', 'Multan Traders', 'accounts@multantraders.pk', 'Multan', 'Cheddar Block 1kg', 'Dairy', 9.80, 18, 176.40),

  -- March 2025
  ('demo-org', 'ORD-2025-007', '2025-03-04', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Arabica Coffee 250g', 'Beverages', 8.90, 25, 222.50),
  ('demo-org', 'ORD-2025-008', '2025-03-16', 'Peshawar Supply', 'desk@peshawarsupply.pk', 'Peshawar', 'Spiced Cashews 500g', 'Snacks', 13.50, 12, 162.00),
  ('demo-org', 'ORD-2025-009', '2025-03-28', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Green Tea 100g', 'Beverages', 4.50, 50, 225.00),

  -- April 2025
  ('demo-org', 'ORD-2025-010', '2025-04-06', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Basmati Rice 5kg', 'Pantry', 18.50, 30, 555.00),
  ('demo-org', 'ORD-2025-011', '2025-04-18', 'Faisalabad Wholesale', 'buy@faisalabadwholesale.pk', 'Faisalabad', 'Cooking Oil 2L', 'Pantry', 7.20, 60, 432.00),
  ('demo-org', 'ORD-2025-012', '2025-04-25', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Roasted Almonds 500g, Spiced Cashews 500g', 'Snacks', 25.50, 8, 204.00),

  -- May 2025
  ('demo-org', 'ORD-2025-013', '2025-05-03', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Whole Milk 1L', 'Dairy', 2.10, 120, 252.00),
  ('demo-org', 'ORD-2025-014', '2025-05-15', 'Multan Traders', 'accounts@multantraders.pk', 'Multan', 'Basmati Rice 5kg', 'Pantry', 18.50, 15, 277.50),
  ('demo-org', 'ORD-2025-015', '2025-05-27', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Arabica Coffee 250g', 'Beverages', 8.90, 20, 178.00),

  -- June 2025
  ('demo-org', 'ORD-2025-016', '2025-06-09', 'Quetta Mart', 'orders@quettamart.pk', 'Quetta', 'Cheddar Block 1kg', 'Dairy', 9.80, 14, 137.20),
  ('demo-org', 'ORD-2025-017', '2025-06-21', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Green Tea 100g, Arabica Coffee 250g', 'Beverages', 13.40, 15, 201.00),

  -- July 2025
  ('demo-org', 'ORD-2025-018', '2025-07-04', 'Faisalabad Wholesale', 'buy@faisalabadwholesale.pk', 'Faisalabad', 'Basmati Rice 5kg', 'Pantry', 18.50, 40, 740.00),
  ('demo-org', 'ORD-2025-019', '2025-07-17', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Roasted Almonds 500g', 'Snacks', 12.00, 20, 240.00),
  ('demo-org', 'ORD-2025-020', '2025-07-29', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Whole Milk 1L', 'Dairy', 2.10, 90, 189.00),

  -- August 2025
  ('demo-org', 'ORD-2025-021', '2025-08-07', 'Peshawar Supply', 'desk@peshawarsupply.pk', 'Peshawar', 'Cooking Oil 2L', 'Pantry', 7.20, 45, 324.00),
  ('demo-org', 'ORD-2025-022', '2025-08-19', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Cheddar Block 1kg', 'Dairy', 9.80, 22, 215.60),

  -- September 2025
  ('demo-org', 'ORD-2025-023', '2025-09-05', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Spiced Cashews 500g', 'Snacks', 13.50, 18, 243.00),
  ('demo-org', 'ORD-2025-024', '2025-09-18', 'Multan Traders', 'accounts@multantraders.pk', 'Multan', 'Green Tea 100g', 'Beverages', 4.50, 35, 157.50),
  ('demo-org', 'ORD-2025-025', '2025-09-28', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Arabica Coffee 250g', 'Beverages', 8.90, 30, 267.00),

  -- October 2025
  ('demo-org', 'ORD-2025-026', '2025-10-08', 'Faisalabad Wholesale', 'buy@faisalabadwholesale.pk', 'Faisalabad', 'Whole Milk 1L', 'Dairy', 2.10, 150, 315.00),
  ('demo-org', 'ORD-2025-027', '2025-10-20', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Basmati Rice 5kg', 'Pantry', 18.50, 25, 462.50),

  -- November 2025
  ('demo-org', 'ORD-2025-028', '2025-11-06', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Cooking Oil 2L', 'Pantry', 7.20, 50, 360.00),
  ('demo-org', 'ORD-2025-029', '2025-11-17', 'Islamabad Mart', 'supply@isbmart.pk', 'Islamabad', 'Roasted Almonds 500g', 'Snacks', 12.00, 25, 300.00),
  ('demo-org', 'ORD-2025-030', '2025-11-26', 'Peshawar Supply', 'desk@peshawarsupply.pk', 'Peshawar', 'Arabica Coffee 250g', 'Beverages', 8.90, 15, 133.50),

  -- December 2025
  ('demo-org', 'ORD-2025-031', '2025-12-04', 'Crescent Retail', 'purchasing@crescentretail.pk', 'Karachi', 'Cheddar Block 1kg', 'Dairy', 9.80, 25, 245.00),
  ('demo-org', 'ORD-2025-032', '2025-12-14', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Pantry', 18.50, 35, 647.50),
  ('demo-org', 'ORD-2025-033', '2025-12-22', 'Lahore Grocers', 'buying@lahoregrocers.pk', 'Lahore', 'Green Tea 100g', 'Beverages', 4.50, 60, 270.00);
