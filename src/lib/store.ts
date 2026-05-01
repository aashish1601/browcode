import { supabase } from "./supabase";
import { validateEnvironmentFiles } from "./fileLimits";
import type {
  Environment,
  EnvironmentFile,
  ExecutionMode,
  Task,
  Session,
  StudentPresence,
  DeviceInfo,
} from "./types";

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .substring(0, 40);
}

// ═══════════════════════════════════════════
// DB row <-> TS type mapping
// ═══════════════════════════════════════════

interface DbEnvironment {
  id: string;
  slug: string;
  name: string;
  description: string;
  language: string;
  packages: string[];
  starter_code: string;
  files_json: EnvironmentFile[] | null;
  owner_id: string;
  is_public: boolean;
  execution_mode: ExecutionMode | null;
  cloud_seconds_used: number | null;
  cloud_seconds_limit: number | null;
  created_at: string;
  updated_at: string;
}

interface DbTask {
  id: string;
  environment_id: string;
  task_order: number;
  title: string;
  instructions: string;
  starter_code: string;
  expected_output: string;
  hints: string[];
  created_at: string;
}

interface DbSession {
  id: string;
  environment_id: string;
  user_id: string;
  code: string;
  current_task_id: string | null;
  task_code_map: Record<string, string> | null;
  completed_task_ids: string[] | null;
  last_active: string;
}

interface DbPresence {
  id: string;
  environment_id: string;
  user_id: string;
  device_info: DeviceInfo | null;
  current_task_id: string | null;
  current_task_title: string;
  has_error: boolean;
  error_message: string;
  last_heartbeat: string;
}

function dbToEnv(row: DbEnvironment, tasks: Task[] = []): Environment {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description || "",
    language: row.language as Environment["language"],
    packages: row.packages || [],
    files: row.files_json || [],
    starterCode: row.starter_code || "",
    tasks,
    executionMode: (row.execution_mode || "auto") as ExecutionMode,
    cloudSecondsUsed: row.cloud_seconds_used ?? 0,
    cloudSecondsLimit: row.cloud_seconds_limit ?? 3600,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ownerId: row.owner_id,
  };
}

function dbToTask(row: DbTask): Task {
  return {
    id: row.id,
    environmentId: row.environment_id,
    order: row.task_order,
    title: row.title,
    instructions: row.instructions || "",
    starterCode: row.starter_code || "",
    expectedOutput: row.expected_output || "",
    hints: row.hints || [],
  };
}

function dbToSession(row: DbSession): Session {
  return {
    id: row.id,
    environmentId: row.environment_id,
    userId: row.user_id,
    code: row.code || "",
    currentTaskId: row.current_task_id,
    taskCodeMap: row.task_code_map || {},
    completedTaskIds: row.completed_task_ids || [],
    lastActive: row.last_active,
  };
}

function dbToPresence(row: DbPresence): StudentPresence {
  const lastHeartbeat = new Date(row.last_heartbeat).getTime();
  const isOnline = Date.now() - lastHeartbeat < 60_000;
  return {
    id: row.id,
    userId: row.user_id,
    environmentId: row.environment_id,
    deviceInfo: row.device_info || { browser: "Unknown", os: "Unknown", screenWidth: 0 },
    currentTaskId: row.current_task_id,
    currentTaskTitle: row.current_task_title || "",
    hasError: row.has_error,
    errorMessage: row.error_message || "",
    lastHeartbeat: row.last_heartbeat,
    isOnline,
  };
}

function getClient() {
  if (!supabase) throw new Error("Supabase is not configured. Add env vars to .env.local");
  return supabase;
}

/** Ensure the current auth user has a row in profiles (needed for FK). */
async function ensureProfile(
  db: ReturnType<typeof getClient>,
  userId: string,
  displayName?: string
): Promise<void> {
  const { data } = await db
    .from("profiles")
    .select("id")
    .eq("id", userId)
    .maybeSingle();

  if (!data) {
    await db.from("profiles").insert({
      id: userId,
      display_name: displayName || "",
      role: "admin",
    });
  }
}

// ═══════════════════════════════════════════
// ENVIRONMENTS
// ═══════════════════════════════════════════

export async function getEnvironments(): Promise<Environment[]> {
  const db = getClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return [];

  const { data, error } = await db
    .from("environments")
    .select("*")
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to fetch environments:", error.message);
    return [];
  }

  return (data || []).map((row: DbEnvironment) => dbToEnv(row));
}

export async function getEnvironment(
  idOrSlug: string
): Promise<Environment | null> {
  const db = getClient();

  const isUUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      idOrSlug
    );

  const query = db.from("environments").select("*");
  const { data, error } = await (isUUID
    ? query.or(`slug.eq.${idOrSlug},id.eq.${idOrSlug}`)
    : query.eq("slug", idOrSlug)
  )
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("getEnvironment failed:", idOrSlug, error.message);
    return null;
  }
  if (!data) return null;

  const tasks = await getTasks(data.id);
  return dbToEnv(data, tasks);
}

export async function saveEnvironment(
  env: Partial<Environment> & { name: string }
): Promise<Environment> {
  const db = getClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) throw new Error("You must be logged in to create environments.");

  await ensureProfile(db, user.id, user.user_metadata?.display_name);

  // Validate uploaded files against the canonical caps. This is the only
  // server-trusted enforcement point — RLS doesn't gate JSONB row size,
  // so without this a teacher could publish a 50 MB env that breaks
  // Pyodide and runs up cloud-upload bandwidth bills.
  const filesValidation = validateEnvironmentFiles(env.files ?? []);
  if (!filesValidation.ok) {
    throw new Error(filesValidation.error);
  }
  const safeFiles = filesValidation.files;

  const slug = slugify(env.name);

  if (env.id) {
    const { data, error } = await db
      .from("environments")
      .update({
        name: env.name,
        description: env.description || "",
        language: env.language || "python",
        packages: env.packages || [],
        starter_code: env.starterCode || "",
        files_json: safeFiles,
        execution_mode: env.executionMode || "auto",
      })
      .eq("id", env.id)
      .eq("owner_id", user.id)
      .select()
      .single();

    if (error) throw new Error(`Update failed: ${error.message}`);

    if (env.tasks) {
      await syncTasks(env.id, env.tasks);
    }

    const tasks = await getTasks(env.id);
    return dbToEnv(data, tasks);
  }

  const { data, error } = await db
    .from("environments")
    .insert({
      slug,
      name: env.name,
      description: env.description || "",
      language: env.language || "python",
      packages: env.packages || [],
      starter_code: env.starterCode || "",
      files_json: safeFiles,
      owner_id: user.id,
      is_public: true,
      execution_mode: env.executionMode || "auto",
    })
    .select()
    .single();

  if (error) {
    if (
      error.message.includes("duplicate") ||
      error.message.includes("unique")
    ) {
      const retrySlug = `${slug}-${Math.random().toString(36).substring(2, 6)}`;
      const { data: retryData, error: retryError } = await db
        .from("environments")
        .insert({
          slug: retrySlug,
          name: env.name,
          description: env.description || "",
          language: env.language || "python",
          packages: env.packages || [],
          starter_code: env.starterCode || "",
          files_json: safeFiles,
          owner_id: user.id,
          is_public: true,
          execution_mode: env.executionMode || "auto",
        })
        .select()
        .single();

      if (retryError) throw new Error(`Insert failed: ${retryError.message}`);

      if (env.tasks && env.tasks.length > 0) {
        await syncTasks(retryData.id, env.tasks);
      }
      const tasks = await getTasks(retryData.id);
      return dbToEnv(retryData, tasks);
    }

    throw new Error(`Insert failed: ${error.message}`);
  }

  if (env.tasks && env.tasks.length > 0) {
    await syncTasks(data.id, env.tasks);
  }
  const tasks = await getTasks(data.id);
  return dbToEnv(data, tasks);
}

export async function deleteEnvironment(id: string): Promise<void> {
  const db = getClient();
  const { error } = await db.from("environments").delete().eq("id", id);
  if (error) console.error("Delete failed:", error.message);
}

// ═══════════════════════════════════════════
// TASKS
// ═══════════════════════════════════════════

export async function getTasks(environmentId: string): Promise<Task[]> {
  const db = getClient();
  const { data, error } = await db
    .from("tasks")
    .select("*")
    .eq("environment_id", environmentId)
    .order("task_order", { ascending: true });

  if (error) {
    console.error("getTasks failed:", error.message);
    return [];
  }
  return (data || []).map(dbToTask);
}

/** Replace all tasks for an environment with the provided list. */
async function syncTasks(
  environmentId: string,
  tasks: Partial<Task>[]
): Promise<void> {
  const db = getClient();

  // Delete existing tasks
  await db.from("tasks").delete().eq("environment_id", environmentId);

  if (tasks.length === 0) return;

  const rows = tasks.map((t, i) => ({
    environment_id: environmentId,
    task_order: i,
    title: t.title || `Task ${i + 1}`,
    instructions: t.instructions || "",
    starter_code: t.starterCode || "",
    expected_output: t.expectedOutput || "",
    hints: t.hints || [],
  }));

  const { error } = await db.from("tasks").insert(rows);
  if (error) console.error("syncTasks failed:", error.message);
}

// ═══════════════════════════════════════════
// SESSIONS
// ═══════════════════════════════════════════

export async function getSession(
  environmentId: string,
  userId: string = "anonymous"
): Promise<Session | null> {
  const db = getClient();

  const { data, error } = await db
    .from("sessions")
    .select("*")
    .eq("environment_id", environmentId)
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("getSession failed:", error.message);
    return null;
  }
  return data ? dbToSession(data) : null;
}

export async function saveSession(
  environmentId: string,
  code: string,
  userId: string = "anonymous",
  extra?: {
    currentTaskId?: string | null;
    taskCodeMap?: Record<string, string>;
    completedTaskIds?: string[];
  }
): Promise<void> {
  try {
    const db = getClient();

    const row: Record<string, unknown> = {
      environment_id: environmentId,
      user_id: userId,
      code,
      last_active: new Date().toISOString(),
    };

    if (extra?.currentTaskId !== undefined) row.current_task_id = extra.currentTaskId;
    if (extra?.taskCodeMap) row.task_code_map = extra.taskCodeMap;
    if (extra?.completedTaskIds) row.completed_task_ids = extra.completedTaskIds;

    const { error } = await db
      .from("sessions")
      .upsert(row, { onConflict: "environment_id,user_id" });

    if (error && !isTransientNetworkError(error.message)) {
      // Real database errors (RLS, FK, schema) — worth surfacing.
      console.warn("Session save failed:", error.message);
    }
    // Transient fetch failures are silently ignored — the next
    // heartbeat (every few seconds) will retry. saveSession is
    // idempotent so a missed save is harmless.
  } catch {
    // Same reasoning as above — network errors swallowed silently.
  }
}

/**
 * Heuristic: true if the supabase error.message is a network/transport
 * blip (page nav cancelled an in-flight fetch, brief offline, browser
 * extension blocked, auth-token lock contention) rather than a real
 * database / RLS error. We don't want auto-save to spam warns for
 * those — they self-heal on the next heartbeat.
 */
function isTransientNetworkError(message: string): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  return (
    m.includes("failed to fetch") ||
    m.includes("network") ||
    m.includes("aborted") ||
    m.includes("load failed") ||
    m.includes("networkerror")
  );
}

/** Get all sessions for an environment (for teacher dashboard). */
export async function getEnvironmentSessions(
  environmentId: string
): Promise<Session[]> {
  const db = getClient();
  const { data, error } = await db
    .from("sessions")
    .select("*")
    .eq("environment_id", environmentId)
    .order("last_active", { ascending: false });

  if (error) {
    console.error("getEnvironmentSessions failed:", error.message);
    return [];
  }
  return (data || []).map(dbToSession);
}

// ═══════════════════════════════════════════
// STUDENT PRESENCE
// ═══════════════════════════════════════════

export function getDeviceInfo(): DeviceInfo {
  if (typeof window === "undefined")
    return { browser: "Unknown", os: "Unknown", screenWidth: 0 };

  const ua = navigator.userAgent;

  let browser = "Unknown";
  if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Edg")) browser = "Edge";
  else if (ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("Safari")) browser = "Safari";

  let os = "Unknown";
  if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Mac")) os = "macOS";
  else if (ua.includes("Linux")) os = "Linux";
  else if (ua.includes("Android")) os = "Android";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS";
  else if (ua.includes("CrOS")) os = "ChromeOS";

  return { browser, os, screenWidth: window.innerWidth };
}

export async function sendHeartbeat(
  environmentId: string,
  userId: string,
  extra?: {
    currentTaskId?: string | null;
    currentTaskTitle?: string;
    hasError?: boolean;
    errorMessage?: string;
  }
): Promise<void> {
  try {
    const db = getClient();

    const row: Record<string, unknown> = {
      environment_id: environmentId,
      user_id: userId,
      device_info: getDeviceInfo(),
      last_heartbeat: new Date().toISOString(),
    };

    if (extra?.currentTaskId !== undefined) row.current_task_id = extra.currentTaskId;
    if (extra?.currentTaskTitle !== undefined) row.current_task_title = extra.currentTaskTitle;
    if (extra?.hasError !== undefined) row.has_error = extra.hasError;
    if (extra?.errorMessage !== undefined) row.error_message = extra.errorMessage;

    await db
      .from("student_presence")
      .upsert(row, { onConflict: "environment_id,user_id" });
  } catch {
    // Non-critical
  }
}

export async function getPresence(
  environmentId: string
): Promise<StudentPresence[]> {
  const db = getClient();
  const { data, error } = await db
    .from("student_presence")
    .select("*")
    .eq("environment_id", environmentId)
    .order("last_heartbeat", { ascending: false });

  if (error) {
    console.error("getPresence failed:", error.message);
    return [];
  }
  return (data || []).map(dbToPresence);
}

/** Subscribe to real-time presence changes for an environment. */
export function subscribePresence(
  environmentId: string,
  onUpdate: () => void
) {
  const db = getClient();
  const channel = db
    .channel(`presence-${environmentId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "student_presence",
        filter: `environment_id=eq.${environmentId}`,
      },
      () => onUpdate()
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "sessions",
        filter: `environment_id=eq.${environmentId}`,
      },
      () => onUpdate()
    )
    .subscribe();

  return () => {
    db.removeChannel(channel);
  };
}
