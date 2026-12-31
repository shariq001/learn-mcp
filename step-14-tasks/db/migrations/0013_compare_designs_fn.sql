-- Step 12, Migration 0013: SECURITY DEFINER read helpers for compare_designs.
-- Allows mcp_connector to run the flat-vs-3NF comparison without granting
-- direct SELECT access on staging.* tables.

CREATE OR REPLACE FUNCTION public.get_flat_sales_org_count(p_org_id TEXT)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, staging
AS $$
  SELECT COUNT(*)::int FROM staging.flat_sales WHERE org_id = p_org_id;
$$;

CREATE OR REPLACE FUNCTION public.get_flat_sales_top_products(p_org_id TEXT)
RETURNS TABLE(product_name TEXT, row_count INTEGER, revenue TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, staging
AS $$
  SELECT product_name, COUNT(*)::int AS row_count, ROUND(SUM(line_total), 2)::text AS revenue
  FROM staging.flat_sales
  WHERE org_id = p_org_id
  GROUP BY product_name
  ORDER BY SUM(line_total) DESC;
$$;

CREATE OR REPLACE FUNCTION public.get_flat_sales_customer_drift(p_org_id TEXT)
RETURNS TABLE(customer_name TEXT, repeated_rows INTEGER)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, staging
AS $$
  SELECT customer_name, COUNT(*)::int AS repeated_rows
  FROM staging.flat_sales
  WHERE org_id = p_org_id
  GROUP BY customer_name
  ORDER BY repeated_rows DESC, customer_name ASC;
$$;

CREATE OR REPLACE FUNCTION public.get_flat_sales_order_integrity(p_org_id TEXT)
RETURNS TABLE(flat_rows INTEGER, distinct_orders INTEGER, flat_revenue TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, staging
AS $$
  SELECT
    COUNT(*)::int AS flat_rows,
    COUNT(DISTINCT order_id)::int AS distinct_orders,
    ROUND(SUM(line_total), 2)::text AS flat_revenue
  FROM staging.flat_sales
  WHERE org_id = p_org_id;
$$;

GRANT EXECUTE ON FUNCTION
  public.get_flat_sales_org_count(TEXT),
  public.get_flat_sales_top_products(TEXT),
  public.get_flat_sales_customer_drift(TEXT),
  public.get_flat_sales_order_integrity(TEXT)
TO mcp_connector;
