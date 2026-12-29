-- Step 08, Migration 0010: HNSW vector indexes for cosine similarity search.
-- At small table sizes (dozens of rows), Postgres rightly prefers a sequential scan.
-- Once a table grows into thousands of passages, HNSW keeps nearest-neighbour search fast.

CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_products_description_embedding_hnsw
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops);
