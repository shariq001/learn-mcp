-- Step 07: Multi-tenancy routing table mapping each organization to its
-- isolation tier ('shared' or 'enterprise') and Hyperdrive binding name.
CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'enterprise')),
  db_binding TEXT NOT NULL DEFAULT 'HYPERDRIVE',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
