-- Step 12, Migration 0012: Background order import jobs and per-row outcomes.
-- Both tables are tenant-scoped with org_id and protected by forced RLS.

CREATE TABLE IF NOT EXISTS public.imports (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'completed', 'completed_with_errors', 'refused')),
  refusal_reason TEXT,
  total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS public.import_rows (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_number INTEGER NOT NULL CHECK (row_number >= 1),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  order_id TEXT,
  error_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id)
    REFERENCES public.imports (org_id, import_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_import_rows_org_import_status
  ON public.import_rows (org_id, import_id, status, row_number);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.imports;
CREATE POLICY tenant_isolation ON public.imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.import_rows;
CREATE POLICY tenant_isolation ON public.import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.imports, public.import_rows
  TO mcp_connector;

REVOKE TRUNCATE
  ON public.imports, public.import_rows
  FROM mcp_connector, PUBLIC;
