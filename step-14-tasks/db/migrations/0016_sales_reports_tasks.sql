-- Step 14, Migration 0016: Extend sales_reports for MCP Tasks, progress, date ranges,
-- cancellation, and input_required elicitation state.

ALTER TABLE public.sales_reports
  DROP CONSTRAINT IF EXISTS sales_reports_status_check;

ALTER TABLE public.sales_reports
  ADD CONSTRAINT sales_reports_status_check
  CHECK (
    status IN (
      'running',
      'input_required',
      'waiting_approval',
      'published',
      'completed',
      'refused',
      'cancelled',
      'failed'
    )
  );

ALTER TABLE public.sales_reports
  ADD COLUMN IF NOT EXISTS start_date DATE,
  ADD COLUMN IF NOT EXISTS end_date DATE,
  ADD COLUMN IF NOT EXISTS progress_percent INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status_message TEXT,
  ADD COLUMN IF NOT EXISTS is_task BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS elicitation_json JSONB;
