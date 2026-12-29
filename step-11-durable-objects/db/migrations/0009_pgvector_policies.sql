-- Step 08, Migration 0009: pgvector extension, policy_documents, policy_passages,
-- and product descriptions + embeddings under forced Row-Level Security (RLS).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS public.policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line >= 1),
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Populate one plain sentence per sample product (idempotent).
UPDATE public.products
SET description = CASE name
  WHEN 'Basmati Rice 5kg' THEN 'Long-grain aged basmati rice packed in 5kg wholesale sacks for dry pantry storage.'
  WHEN 'Cooking Oil 2L' THEN 'Refined vegetable cooking oil in 2-liter sealed bottles for commercial kitchens and retail shelves.'
  WHEN 'Green Tea 100g' THEN 'Loose-leaf green tea in 100g foil-lined pouches to preserve aroma at ambient temperature.'
  WHEN 'Roasted Almonds 500g' THEN 'Dry-roasted whole almonds in 500g resealable snack packs for retail and corporate pantries.'
  WHEN 'Whole Milk 1L' THEN 'Fresh pasteurized whole dairy milk in 1-liter cartons requiring refrigerated cold storage between 2C and 4C.'
  WHEN 'Cheddar Block 1kg' THEN 'Aged cheddar cheese block in 1kg vacuum-sealed packs for chilled deli and cold-chain storage.'
  WHEN 'Arabica Coffee 250g' THEN 'Medium-roast whole-bean Arabica coffee in 250g valve bags for cafes and office brewers.'
  WHEN 'Spiced Cashews 500g' THEN 'Lightly salted and spiced roasted cashews in 500g airtight snack tubs.'
  ELSE name || ' supplied in standard wholesale packaging.'
END
WHERE description IS NULL;

-- Grant least-privilege access to mcp_connector and revoke TRUNCATE (RLS gap).
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.policy_documents, public.policy_passages
  TO mcp_connector;

REVOKE TRUNCATE
  ON public.policy_documents, public.policy_passages
  FROM mcp_connector, PUBLIC;

-- Force Row-Level Security on both new tables (same pattern as Migration 0006).
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_documents;
CREATE POLICY tenant_isolation ON public.policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_passages;
CREATE POLICY tenant_isolation ON public.policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
