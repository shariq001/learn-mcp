-- Step 13, Migration 0015: Durable year-end sales reports driven by Cloudflare Workflows.
-- Tenant-scoped with org_id and protected by forced RLS.

CREATE TABLE IF NOT EXISTS public.sales_reports (
  org_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  started_by TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year >= 2000 AND year <= 2100),
  status TEXT NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'waiting_approval', 'published', 'refused', 'failed')),
  current_step TEXT NOT NULL DEFAULT 'queued',
  total_orders INTEGER NOT NULL DEFAULT 0,
  total_revenue_cents BIGINT NOT NULL DEFAULT 0,
  summary_json JSONB,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  refusal_reason TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_sales_reports_org_year
  ON public.sales_reports (org_id, year, created_at DESC);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.sales_reports;
CREATE POLICY tenant_isolation ON public.sales_reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.sales_reports
  TO mcp_connector;

REVOKE TRUNCATE
  ON public.sales_reports
  FROM mcp_connector, PUBLIC;
