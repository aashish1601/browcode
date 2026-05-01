-- ═══════════════════════════════════════════════════════════════
-- stk.io Migration v5: Atomic cloud-budget consumption
--
-- WHY: The old /api/run-cloud code did a non-atomic
--   1) SELECT cloud_seconds_used, cloud_seconds_limit
--   2) (run code)
--   3) SELECT cloud_seconds_used; UPDATE cloud_seconds_used = X + Δ
-- which races in two ways:
--   A) Two simultaneous Run clicks both pass step (1) when the
--      remaining budget is small but non-zero, then both run.
--   B) Two simultaneous step-(3) updates can lose increments
--      (classic read-modify-write race).
--
-- This migration installs two SECURITY DEFINER functions that the
-- API route calls via supabase.rpc(...). Both take a row-level lock
-- (FOR UPDATE) on the environments row, so the budget check + write
-- happens atomically inside Postgres.
--
-- API contract:
--   try_charge_cloud_seconds(env_id, seconds)
--     → { ok: bool, used: int, max_limit: int }
--     - ok=true  : seconds were charged; safe to proceed
--     - ok=false : would exceed limit; do not run
--     - row not found: ok=false with used=0, max_limit=0
--
--   refund_cloud_seconds(env_id, seconds)
--     - Always succeeds; floors at 0.
--     - Used to give back over-reserved seconds when a run finishes
--       early (we reserve a small upfront budget to make the gate
--       atomic, then reconcile to the actual elapsed time).
--
-- Run this in the Supabase SQL Editor. Safe to re-run.
-- ═══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.try_charge_cloud_seconds(
  p_env_id   uuid,
  p_seconds  int
)
RETURNS TABLE(ok boolean, used int, max_limit int)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_used  int;
  v_limit int;
BEGIN
  -- Defensive: never charge a negative/zero amount.
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    p_seconds := 1;
  END IF;

  SELECT e.cloud_seconds_used, e.cloud_seconds_limit
    INTO v_used, v_limit
    FROM public.environments e
    WHERE e.id = p_env_id
    FOR UPDATE;             -- row lock; serializes concurrent callers

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0;
    RETURN;
  END IF;

  IF v_used + p_seconds > v_limit THEN
    -- Budget would be exceeded by this charge; reject without writing.
    RETURN QUERY SELECT false, v_used, v_limit;
    RETURN;
  END IF;

  UPDATE public.environments
    SET cloud_seconds_used = v_used + p_seconds
    WHERE id = p_env_id;

  RETURN QUERY SELECT true, v_used + p_seconds, v_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_cloud_seconds(
  p_env_id   uuid,
  p_seconds  int
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    RETURN;
  END IF;

  UPDATE public.environments
    SET cloud_seconds_used = GREATEST(0, cloud_seconds_used - p_seconds)
    WHERE id = p_env_id;
END;
$$;

-- Lock down: only the service role / postgres should ever invoke these
-- directly. (The functions are SECURITY DEFINER so the caller's RLS
-- doesn't matter, but we still don't want anon JWTs hammering them.)
REVOKE ALL ON FUNCTION public.try_charge_cloud_seconds(uuid, int) FROM public;
REVOKE ALL ON FUNCTION public.try_charge_cloud_seconds(uuid, int) FROM anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.try_charge_cloud_seconds(uuid, int) TO service_role;

REVOKE ALL ON FUNCTION public.refund_cloud_seconds(uuid, int) FROM public;
REVOKE ALL ON FUNCTION public.refund_cloud_seconds(uuid, int) FROM anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.refund_cloud_seconds(uuid, int) TO service_role;
