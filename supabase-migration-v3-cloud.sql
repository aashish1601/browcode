-- ═══════════════════════════════════════════════════════════════
-- stk.io Migration v3: Hybrid Execution (browser + cloud)
-- Run this in the Supabase SQL Editor. Safe to re-run.
-- ═══════════════════════════════════════════════════════════════

-- Execution mode: "auto" (detect), "browser" (force Pyodide), "cloud" (force sandbox)
ALTER TABLE public.environments
  ADD COLUMN IF NOT EXISTS execution_mode text
    DEFAULT 'auto'
    CHECK (execution_mode IN ('auto', 'browser', 'cloud'));

-- Cloud usage tracking (per environment, in seconds)
ALTER TABLE public.environments
  ADD COLUMN IF NOT EXISTS cloud_seconds_used integer DEFAULT 0;

ALTER TABLE public.environments
  ADD COLUMN IF NOT EXISTS cloud_seconds_limit integer DEFAULT 3600; -- 1 hour/month free
