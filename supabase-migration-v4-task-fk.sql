-- ═══════════════════════════════════════════════════════════════
-- stk.io Migration v4: Loosen task FK constraints
--
-- WHY: When a teacher edits + republishes an environment, syncTasks
-- does a hard DELETE + INSERT, which generates brand-new task UUIDs.
-- Any in-flight session save / heartbeat from a stale browser tab
-- still references the old IDs and fails with:
--   "violates foreign key constraint sessions_current_task_id_fkey"
--
-- The current_task_id columns are just progress metadata, not
-- authoritative data. Dropping the FK is safe and removes the noise.
--
-- Run this in the Supabase SQL Editor. Safe to re-run.
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE public.sessions
  DROP CONSTRAINT IF EXISTS sessions_current_task_id_fkey;

ALTER TABLE public.student_presence
  DROP CONSTRAINT IF EXISTS student_presence_current_task_id_fkey;

-- The columns themselves stay as `uuid` — we still want type safety,
-- just no referential constraint to the (frequently-recreated) tasks table.
