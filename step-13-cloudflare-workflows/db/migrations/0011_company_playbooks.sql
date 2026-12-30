-- Step 10: Per-company playbook settings stored in Neon with strict Row-Level Security.
CREATE TABLE IF NOT EXISTS public.company_playbooks (
  org_id TEXT PRIMARY KEY,
  sales_targets TEXT NOT NULL DEFAULT '' CHECK (char_length(sales_targets) <= 500),
  product_terms TEXT NOT NULL DEFAULT '' CHECK (char_length(product_terms) <= 500),
  sign_off_steps TEXT NOT NULL DEFAULT '' CHECK (char_length(sign_off_steps) <= 500),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_playbooks_tenant_isolation ON public.company_playbooks;
CREATE POLICY company_playbooks_tenant_isolation ON public.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbooks TO mcp_connector;
