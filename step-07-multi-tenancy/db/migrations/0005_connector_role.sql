-- Step 06, Migration 0005: Least-privilege connector role for the MCP Worker.
-- Created via SQL migration (not the Neon console) so it does NOT inherit neon_superuser
-- or BYPASSRLS, ensuring Row-Level Security policies always apply to the server.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcp_connector') THEN
    CREATE ROLE mcp_connector WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  ELSE
    ALTER ROLE mcp_connector WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO mcp_connector;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.customers, public.categories, public.products, public.orders, public.order_items
  TO mcp_connector;

-- Close RLS gap (lesson 19.10): RLS does not apply to TRUNCATE.
REVOKE TRUNCATE
  ON public.customers, public.categories, public.products, public.orders, public.order_items
  FROM mcp_connector, PUBLIC;

-- Connector must never read or write staging tables.
REVOKE ALL ON SCHEMA staging FROM mcp_connector;
