-- ═══════════════════════════════════════════════════════════════
-- stk.io Production Schema v2
-- Run this FRESH in Supabase SQL Editor (drop old tables first)
-- ═══════════════════════════════════════════════════════════════

DROP TABLE IF EXISTS public.student_presence CASCADE;
DROP TABLE IF EXISTS public.session_events CASCADE;
DROP TABLE IF EXISTS public.sessions CASCADE;
DROP TABLE IF EXISTS public.tasks CASCADE;
DROP TABLE IF EXISTS public.environment_files CASCADE;
DROP TABLE IF EXISTS public.environments CASCADE;
DROP TABLE IF EXISTS public.profiles CASCADE;
DROP FUNCTION IF EXISTS public.handle_new_user() CASCADE;
DROP FUNCTION IF EXISTS public.update_updated_at() CASCADE;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ══════════════════════════════
-- 1. PROFILES (extends Supabase Auth)
-- ══════════════════════════════

CREATE TABLE public.profiles (
  id uuid REFERENCES auth.users ON DELETE CASCADE PRIMARY KEY,
  display_name text,
  role text CHECK (role IN ('admin', 'student')) DEFAULT 'admin',
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can read profiles"
  ON public.profiles FOR SELECT USING (true);

CREATE POLICY "Users can update own profile"
  ON public.profiles FOR UPDATE USING (auth.uid() = id);

CREATE POLICY "Users can insert own profile"
  ON public.profiles FOR INSERT WITH CHECK (auth.uid() = id);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, role)
  VALUES (new.id, new.raw_user_meta_data->>'display_name', 'admin');
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();

-- ══════════════════════════════
-- 2. ENVIRONMENTS
-- ══════════════════════════════

CREATE TABLE public.environments (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  slug text UNIQUE NOT NULL,
  name text NOT NULL,
  description text DEFAULT '',
  language text CHECK (language IN ('python', 'javascript', 'sql', 'r')) DEFAULT 'python',
  packages text[] DEFAULT '{}',
  starter_code text DEFAULT '',
  files_json jsonb DEFAULT '[]',
  owner_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  is_public boolean DEFAULT true,
  execution_mode text CHECK (execution_mode IN ('auto', 'browser', 'cloud')) DEFAULT 'auto',
  cloud_seconds_used integer DEFAULT 0,
  cloud_seconds_limit integer DEFAULT 3600,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.environments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public envs are readable by anyone"
  ON public.environments FOR SELECT
  USING (is_public = true OR auth.uid() = owner_id);

CREATE POLICY "Authenticated users can create envs"
  ON public.environments FOR INSERT
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "Owners can update their envs"
  ON public.environments FOR UPDATE
  USING (auth.uid() = owner_id);

CREATE POLICY "Owners can delete their envs"
  ON public.environments FOR DELETE
  USING (auth.uid() = owner_id);

-- ══════════════════════════════
-- 3. TASKS (exercises within an environment)
-- ══════════════════════════════

CREATE TABLE public.tasks (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  environment_id uuid REFERENCES public.environments(id) ON DELETE CASCADE NOT NULL,
  task_order integer NOT NULL DEFAULT 0,
  title text NOT NULL DEFAULT 'Untitled Task',
  instructions text NOT NULL DEFAULT '',
  starter_code text NOT NULL DEFAULT '',
  expected_output text DEFAULT '',
  hints text[] DEFAULT '{}',
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tasks readable with environment"
  ON public.tasks FOR SELECT USING (true);

CREATE POLICY "Env owners can create tasks"
  ON public.tasks FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.environments
      WHERE id = environment_id AND owner_id = auth.uid()
    )
  );

CREATE POLICY "Env owners can update tasks"
  ON public.tasks FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.environments
      WHERE id = environment_id AND owner_id = auth.uid()
    )
  );

CREATE POLICY "Env owners can delete tasks"
  ON public.tasks FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.environments
      WHERE id = environment_id AND owner_id = auth.uid()
    )
  );

-- ══════════════════════════════
-- 4. SESSIONS (student saved work)
-- ══════════════════════════════

CREATE TABLE public.sessions (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  environment_id uuid REFERENCES public.environments(id) ON DELETE CASCADE NOT NULL,
  user_id text NOT NULL,
  code text DEFAULT '',
  -- NOTE: current_task_id is loose metadata (no FK). Re-publishing tasks
  -- destroys + recreates rows with new UUIDs, so a strict FK causes
  -- spurious FK violations from stale browser tabs. See migration v4.
  current_task_id uuid,
  task_code_map jsonb DEFAULT '{}',
  completed_task_ids text[] DEFAULT '{}',
  last_active timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(),
  UNIQUE(environment_id, user_id)
);

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can read sessions"
  ON public.sessions FOR SELECT USING (true);

CREATE POLICY "Anyone can create sessions"
  ON public.sessions FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can update sessions"
  ON public.sessions FOR UPDATE USING (true);

-- ══════════════════════════════
-- 5. STUDENT PRESENCE (real-time tracking)
-- ══════════════════════════════

CREATE TABLE public.student_presence (
  id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
  environment_id uuid REFERENCES public.environments(id) ON DELETE CASCADE NOT NULL,
  user_id text NOT NULL,
  device_info jsonb DEFAULT '{}',
  current_task_id uuid, -- loose metadata, no FK (see migration v4)
  current_task_title text DEFAULT '',
  has_error boolean DEFAULT false,
  error_message text DEFAULT '',
  last_heartbeat timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now(),
  UNIQUE(environment_id, user_id)
);

ALTER TABLE public.student_presence ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can read presence"
  ON public.student_presence FOR SELECT USING (true);

CREATE POLICY "Anyone can insert presence"
  ON public.student_presence FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can update presence"
  ON public.student_presence FOR UPDATE USING (true);

-- ══════════════════════════════
-- 6. INDEXES
-- ══════════════════════════════

CREATE INDEX idx_environments_slug ON public.environments(slug);
CREATE INDEX idx_environments_owner ON public.environments(owner_id);
CREATE INDEX idx_tasks_env ON public.tasks(environment_id, task_order);
CREATE INDEX idx_sessions_env_user ON public.sessions(environment_id, user_id);
CREATE INDEX idx_presence_env ON public.student_presence(environment_id);
CREATE INDEX idx_presence_heartbeat ON public.student_presence(last_heartbeat);

-- ══════════════════════════════
-- 7. UPDATED_AT TRIGGER
-- ══════════════════════════════

CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS trigger AS $$
BEGIN
  new.updated_at = now();
  RETURN new;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER set_updated_at
  BEFORE UPDATE ON public.environments
  FOR EACH ROW EXECUTE PROCEDURE public.update_updated_at();

-- ══════════════════════════════
-- 8. ENABLE REALTIME for presence
-- ══════════════════════════════

ALTER PUBLICATION supabase_realtime ADD TABLE public.student_presence;
ALTER PUBLICATION supabase_realtime ADD TABLE public.sessions;

-- ══════════════════════════════
-- 9. ATOMIC CLOUD-BUDGET RPC (see migration v5)
--    Used by /api/run-cloud to gate execution without races.
-- ══════════════════════════════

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
  IF p_seconds IS NULL OR p_seconds <= 0 THEN
    p_seconds := 1;
  END IF;

  SELECT e.cloud_seconds_used, e.cloud_seconds_limit
    INTO v_used, v_limit
    FROM public.environments e
    WHERE e.id = p_env_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0;
    RETURN;
  END IF;

  IF v_used + p_seconds > v_limit THEN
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

REVOKE ALL ON FUNCTION public.try_charge_cloud_seconds(uuid, int) FROM public;
REVOKE ALL ON FUNCTION public.try_charge_cloud_seconds(uuid, int) FROM anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.try_charge_cloud_seconds(uuid, int) TO service_role;

REVOKE ALL ON FUNCTION public.refund_cloud_seconds(uuid, int) FROM public;
REVOKE ALL ON FUNCTION public.refund_cloud_seconds(uuid, int) FROM anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.refund_cloud_seconds(uuid, int) TO service_role;
