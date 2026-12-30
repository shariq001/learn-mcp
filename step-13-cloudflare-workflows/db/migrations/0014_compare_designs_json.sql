-- Step 12, Migration 0014: Single SECURITY DEFINER JSONB helper for compare_designs.
-- Keeps staging.* and demo-org fallback isolated from mcp_connector's direct table privileges.

CREATE OR REPLACE FUNCTION public.compare_flat_vs_3nf(
  p_caller_org_id TEXT,
  p_comparison TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, staging
AS $$
DECLARE
  v_staging_count INTEGER;
  v_target_org TEXT;
  v_flat JSONB;
  v_norm JSONB;
BEGIN
  SELECT COUNT(*)::int INTO v_staging_count
  FROM staging.flat_sales
  WHERE org_id = p_caller_org_id;

  IF v_staging_count > 0 THEN
    v_target_org := p_caller_org_id;
  ELSE
    v_target_org := 'demo-org';
  END IF;

  IF p_comparison = 'top_products' THEN
    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_flat
    FROM (
      SELECT product_name, COUNT(*)::int AS row_count, ROUND(SUM(line_total), 2)::text AS revenue
      FROM staging.flat_sales
      WHERE org_id = v_target_org
      GROUP BY product_name
      ORDER BY SUM(line_total) DESC
    ) t;

    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_norm
    FROM (
      SELECT p.name AS product_name, SUM(oi.quantity)::int AS units_sold, ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
      FROM public.order_items oi
      JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = v_target_org
      GROUP BY p.name
      ORDER BY SUM(oi.quantity * oi.unit_price) DESC
    ) t;
  ELSIF p_comparison = 'customer_city_drift' THEN
    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_flat
    FROM (
      SELECT customer_name, COUNT(*)::int AS repeated_rows
      FROM staging.flat_sales
      WHERE org_id = v_target_org
      GROUP BY customer_name
      ORDER BY repeated_rows DESC, customer_name ASC
    ) t;

    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_norm
    FROM (
      SELECT name, city, 1::int AS row_count
      FROM public.customers
      WHERE org_id = v_target_org
      ORDER BY name ASC
    ) t;
  ELSE
    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_flat
    FROM (
      SELECT COUNT(*)::int AS flat_rows, COUNT(DISTINCT order_id)::int AS distinct_orders, ROUND(SUM(line_total), 2)::text AS total_revenue
      FROM staging.flat_sales
      WHERE org_id = v_target_org
    ) t;

    SELECT COALESCE(jsonb_agg(t), '[]'::jsonb) INTO v_norm
    FROM (
      SELECT COUNT(*)::int AS order_items_rows, COUNT(DISTINCT order_id)::int AS distinct_orders, ROUND(SUM(quantity * unit_price), 2)::text AS total_revenue
      FROM public.order_items
      WHERE org_id = v_target_org
    ) t;
  END IF;

  RETURN jsonb_build_object(
    'targetOrg', v_target_org,
    'flatRows', v_flat,
    'normalizedRows', v_norm
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.compare_flat_vs_3nf(TEXT, TEXT) TO mcp_connector;
