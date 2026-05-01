/**
 * POST /api/run-cloud
 * ─────────────────────────────────────────────────────────────────────
 * Server-sent-event endpoint that runs student Python code inside an
 * E2B (https://e2b.dev) microVM sandbox. Output streams live back to
 * the browser so the student sees stdout/stderr/charts as they happen.
 *
 * SECURITY MODEL — read this before changing any of the gate logic
 * ─────────────────────────────────────────────────────────────────────
 * Every cloud run is gated by FIVE checks, in order:
 *
 *   1) Run-token (HMAC, 5-minute TTL, bound to envId+userId).
 *      Issued by /api/run-token, which itself rate-limits per user.
 *   2) Token's envId must match the environmentId in the request body.
 *   3) Per-user rate limit (cloudRunLimiter): 10 runs/min per userId.
 *   4) Global circuit breaker (cloudRunGlobalLimiter): 60 runs/min
 *      across the whole Vercel function instance.
 *   5) Atomic Postgres budget consume (try_charge_cloud_seconds RPC).
 *      This is FOR-UPDATE-locked so two concurrent runs can't both
 *      pass when the env has only one second of budget left.
 *
 * If you weaken any of these you re-open the doors that let an attacker
 * empty the team's E2B account. There is no need for cloud execution
 * to be reachable without all five.
 *
 * Request body:
 *   {
 *     code: string,
 *     language: "python",
 *     packages?: string[],
 *     files?: { name: string; content: string }[],
 *     environmentId: string,        // required, must match token
 *   }
 *
 * Required headers:
 *   Authorization: Bearer <runToken>
 *
 * Response: text/event-stream of JSON-encoded events:
 *   { type: "status",  text }
 *   { type: "stdout",  text }
 *   { type: "stderr",  text }
 *   { type: "result",  text }
 *   { type: "chart",   imageData }   // base64 PNG
 *   { type: "error",   text, traceback? }
 *   { type: "done",    elapsedSec }
 */

import { Sandbox } from "@e2b/code-interpreter";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { verifyRunToken, isUuidLike } from "@/lib/runToken";
import {
  cloudRunLimiter,
  cloudRunGlobalLimiter,
  getClientIp,
} from "@/lib/rateLimit";
import { validateEnvironmentFiles } from "@/lib/fileLimits";

export const runtime = "nodejs";
// Heavy ML installs (tensorflow, torch) + import + training can easily eat
// 60-180s on a CPU-only sandbox. E2B free tier caps a single sandbox at 5 min.
// On Vercel Hobby maxDuration tops out at 60s; bump on Pro/Enterprise as needed.
export const maxDuration = 300;

// How many seconds we charge upfront atomically before the run starts.
// Keeps the budget gate truly race-free without locking up the whole
// remaining budget for a 2-second print() call.
const RESERVATION_SECONDS = 30;

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

type CloudEvent =
  | { type: "status"; text: string }
  | { type: "stdout"; text: string }
  | { type: "stderr"; text: string }
  | { type: "result"; text: string }
  | { type: "chart"; imageData: string }
  | { type: "error"; text: string; traceback?: string }
  | { type: "done"; elapsedSec: number };

function sseLine(event: CloudEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/** Admin Supabase client (only if service role key is present). */
function getAdminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

interface CloudRunRequest {
  code: string;
  language?: string;
  packages?: string[];
  files?: { name: string; content: string }[];
  environmentId?: string;
}

function jsonError(status: number, error: string, extra?: Record<string, unknown>) {
  return Response.json({ ok: false, error, ...extra }, { status });
}

function sseErrorOnly(text: string, extra: { code?: string } = {}): Response {
  // Some clients prefer a single SSE error message over an HTTP error
  // (it lets the existing useCloudRun stream parser surface the message
  // directly). We use this only for soft failures (budget, rate-limit)
  // where the request itself is well-formed but we won't run.
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(sseLine({ type: "error", text })),
      );
      controller.enqueue(
        encoder.encode(sseLine({ type: "done", elapsedSec: 0 })),
      );
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      ...(extra.code ? { "X-Stkio-Code": extra.code } : {}),
    },
  });
}

// ─────────────────────────────────────────────────────────────────────
// POST handler
// ─────────────────────────────────────────────────────────────────────

export async function POST(req: Request) {
  // ── 1) Token ──
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const verified = verifyRunToken(bearer);
  if (!verified.ok) {
    // Hard 401 (no SSE) so attackers don't get a usable stream channel
    // out of unauthenticated probes.
    if (verified.reason === "no-secret") {
      return jsonError(
        503,
        "Cloud execution is disabled on this server (STKIO_RUN_SECRET not set).",
      );
    }
    return jsonError(401, `Cloud run rejected: ${verified.reason}`);
  }

  // ── 2) Body ──
  let body: CloudRunRequest;
  try {
    body = (await req.json()) as CloudRunRequest;
  } catch {
    return jsonError(400, "Invalid JSON body");
  }

  const {
    code,
    language = "python",
    packages = [],
    files = [],
    environmentId,
  } = body;

  if (!code || typeof code !== "string") {
    return jsonError(400, "Missing code");
  }
  if (code.length > 200_000) {
    // Defense in depth: reject obviously huge payloads early so we don't
    // spend an E2B sandbox just to crash on memory.
    return jsonError(413, "Code is too large (max ~200 KB).");
  }
  if (!environmentId || !isUuidLike(environmentId)) {
    return jsonError(400, "Missing or malformed environmentId");
  }
  if (environmentId !== verified.envId) {
    // Token was issued for env A but the request claims env B — refuse.
    // This is what stops a token leak in env A from being used to drain
    // env B's budget.
    return jsonError(403, "Token does not match environmentId");
  }

  // Validate uploaded files against the same caps `saveEnvironment`
  // enforces. Even with a valid token this stops a hand-crafted POST
  // from shipping a 50 MB blob to E2B (which would burn sandbox time
  // just on the upload).
  const filesValidation = validateEnvironmentFiles(files);
  if (!filesValidation.ok) {
    return jsonError(400, `Invalid files: ${filesValidation.error}`);
  }
  const safeFiles = filesValidation.files;

  // ── 3) Per-user rate limit ──
  const userKey = `u:${verified.userId}`;
  const userLim = cloudRunLimiter.consume(userKey);
  if (!userLim.ok) {
    return jsonError(
      429,
      `Too many cloud runs. Slow down — try again in ${Math.ceil(userLim.retryAfterMs / 1000)}s.`,
      { retryAfterMs: userLim.retryAfterMs },
    );
  }

  // ── 4) Global circuit breaker (per warm function instance) ──
  const ipKey = `ip:${getClientIp(req)}`;
  const ipLim = cloudRunLimiter.consume(ipKey);
  if (!ipLim.ok) {
    return jsonError(
      429,
      `Too many cloud runs from this client. Try again in ${Math.ceil(ipLim.retryAfterMs / 1000)}s.`,
    );
  }
  const globalLim = cloudRunGlobalLimiter.consume("global");
  if (!globalLim.ok) {
    return jsonError(
      503,
      "stk.io cloud is temporarily saturated. Try again in a minute.",
    );
  }

  const apiKey = process.env.E2B_API_KEY;
  const encoder = new TextEncoder();
  const admin = getAdminClient();

  // ── 5) Atomic budget pre-charge ──
  // We reserve RESERVATION_SECONDS upfront via a Postgres function with
  // FOR UPDATE so two simultaneous Run clicks can't both pass. After the
  // run finishes we reconcile (refund unused / charge overage).
  let reservedSeconds = 0;
  if (admin) {
    const { data: charge, error: chargeErr } = await admin.rpc(
      "try_charge_cloud_seconds",
      { p_env_id: environmentId, p_seconds: RESERVATION_SECONDS },
    );
    if (chargeErr) {
      // RPC missing? Fail closed in production but tell the operator
      // exactly what to do.
      return sseErrorOnly(
        `Cloud budget RPC failed (${chargeErr.message}). ` +
          `Run supabase-migration-v5-budget-atomic.sql in your Supabase SQL Editor.`,
      );
    }
    const row = Array.isArray(charge) ? charge[0] : charge;
    if (!row || row.ok !== true) {
      const used = row?.used ?? 0;
      const limit = row?.max_limit ?? 0;
      return sseErrorOnly(
        `Cloud budget exhausted (${used}s / ${limit}s) for this environment. ` +
          `Ask the teacher to raise the limit.`,
      );
    }
    reservedSeconds = RESERVATION_SECONDS;
  } else {
    // No service role key configured — we can't atomically charge the
    // budget. This is fine for local dev but we surface a single
    // server-side warning so it can't be missed in production logs.
    warnMissingServiceRoleOnce();
  }

  // ── Stream ──
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: CloudEvent) => {
        try {
          controller.enqueue(encoder.encode(sseLine(event)));
        } catch {
          // Controller may be closed if the client disconnected
        }
      };

      if (!apiKey) {
        // Refund anything we reserved — we never spent it.
        await refundReservation(admin, environmentId, reservedSeconds);
        send({
          type: "error",
          text:
            "Cloud execution isn't configured on this server. " +
            "Set E2B_API_KEY in your .env.local (grab a free key at https://e2b.dev).",
        });
        send({ type: "done", elapsedSec: 0 });
        controller.close();
        return;
      }

      const start = Date.now();
      let sandbox: Sandbox | null = null;

      try {
        send({ type: "status", text: "Spinning up cloud sandbox..." });

        // Sandbox lifetime — must outlast: install + import + execution.
        // Heavy ML envs need this; small scripts don't but pay no cost
        // because we kill the sandbox in `finally` as soon as runCode returns.
        sandbox = await Sandbox.create({
          apiKey,
          timeoutMs: 280_000, // ~4.7 min — just under E2B's 5-min hard cap
        });

        // Warm-up: patch the kernel so `asyncio.run()` works inside Jupyter's
        // already-running event loop, and quiet down the most common ML
        // logger floods (TensorFlow's absl/oneDNN/CUDA noise, transformers'
        // progress bars, etc.) so they don't drown out student output.
        // All preamble output is swallowed so the student never sees it.
        await sandbox.runCode(
          `
import os, sys, io, contextlib
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")          # silence TF INFO/WARN
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")         # silence oneDNN notice
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "-1")         # don't even probe GPUs
os.environ.setdefault("TRANSFORMERS_NO_ADVISORY_WARNINGS", "1")
_stk_buf = io.StringIO()
with contextlib.redirect_stdout(_stk_buf), contextlib.redirect_stderr(_stk_buf):
    try:
        try:
            import nest_asyncio
        except ImportError:
            import subprocess
            subprocess.run(
                [sys.executable, "-m", "pip", "install", "--quiet", "nest_asyncio"],
                check=False,
                capture_output=True,
            )
            import nest_asyncio
        nest_asyncio.apply()
    except Exception:
        pass
`,
          { language: "python" },
        );

        // Write student files into the sandbox FS so the code can read them.
        // `safeFiles` was already validated for safe filenames + size caps.
        if (safeFiles.length > 0) {
          send({
            type: "status",
            text: `Uploading ${safeFiles.length} file${safeFiles.length > 1 ? "s" : ""}...`,
          });
          for (const f of safeFiles) {
            try {
              await sandbox.files.write(`/home/user/${f.name}`, f.content);
            } catch (err) {
              send({
                type: "stderr",
                text: `Failed to upload ${f.name}: ${(err as Error).message}`,
              });
            }
          }
        }

        // Combine teacher-declared packages with imports parsed from the
        // student's code, so things like `import tensorflow` get installed
        // even when the env's package list doesn't mention it.
        const codeImports = extractTopLevelImports(code).map(
          (m) => IMPORT_TO_PIP[m] || m,
        );
        const candidates = Array.from(
          new Set([...packages.map((p) => p.trim()), ...codeImports]),
        )
          .filter(Boolean)
          // Belt-and-braces: drop anything that doesn't look like a valid pip
          // requirement spec. A real bug here once handed pip the string
          // "Input\n\n\ntf" and crashed the install before tensorflow ran.
          .filter((p) => /^[A-Za-z0-9._-]+([<>=!~][^,\s]+)?$/.test(p));

        // First filter: drop anything we know E2B preinstalled.
        const afterPreinstall = candidates.filter((p) => {
          const base = p.split(/[<>=!~]/)[0].trim().toLowerCase();
          return !PREINSTALLED.has(base);
        });

        // Second filter: ask Python which of these are stdlib or already
        // installed. Stdlib filter avoids `pip install os` (which would
        // pull a malicious lookalike from PyPI). The find_spec probe checks
        // installability *without* actually importing the module — important
        // for heavy packages like tensorflow where a real import would burn
        // 10-15 seconds (and end up running twice, once here and once in
        // user code).
        let toInstall: string[] = [];
        if (afterPreinstall.length > 0) {
          const probe = await sandbox.runCode(
            `
import sys, json, importlib.util
_stk_candidates = ${JSON.stringify(afterPreinstall)}
_stk_stdlib = sys.stdlib_module_names if hasattr(sys, "stdlib_module_names") else set()
_stk_missing = []
for _stk_p in _stk_candidates:
    _stk_base = _stk_p
    for _stk_sep in ("==", ">=", "<=", ">", "<", "~=", "!="):
        if _stk_sep in _stk_base:
            _stk_base = _stk_base.split(_stk_sep)[0]
            break
    _stk_base = _stk_base.strip()
    if _stk_base in _stk_stdlib:
        continue
    try:
        if importlib.util.find_spec(_stk_base) is None:
            _stk_missing.append(_stk_p)
    except (ImportError, ModuleNotFoundError, ValueError):
        _stk_missing.append(_stk_p)
print("__STK_MISSING__" + json.dumps(_stk_missing))
`,
            { language: "python" },
          );
          const probeOut = (probe.logs?.stdout || []).join("");
          const marker = "__STK_MISSING__";
          const idx = probeOut.lastIndexOf(marker);
          if (idx !== -1) {
            try {
              toInstall = JSON.parse(probeOut.slice(idx + marker.length).trim());
            } catch {
              toInstall = afterPreinstall;
            }
          }
        }

        if (toInstall.length > 0) {
          const isHeavy = toInstall.some((p) =>
            /^(tensorflow|tensorflow-cpu|torch|jax|transformers|keras)\b/i.test(p),
          );
          send({
            type: "status",
            text: isHeavy
              ? `Installing ${toInstall.join(", ")} (large packages, ~30-60s)...`
              : `Installing ${toInstall.join(", ")}...`,
          });

          // E2B's commands.run throws on non-zero exit by default, which would
          // mask whatever pip actually said. We swallow the throw so the
          // student sees the real stderr — and so we still try to run the
          // code (a partial install might still let part of it work).
          const args = toInstall.map((p) => JSON.stringify(p)).join(" ");
          const cmd = `python3 -m pip install --no-cache-dir --quiet ${args}`;
          let pipFailed = false;
          let pipExitCode: number | undefined;
          let pipStderr = "";
          let pipStdout = "";
          try {
            const install = await sandbox.commands.run(cmd, {
              timeoutMs: 180_000,
            });
            pipExitCode = install.exitCode;
            pipStderr = install.stderr || "";
            pipStdout = install.stdout || "";
            if (install.exitCode !== 0) pipFailed = true;
          } catch (err) {
            pipFailed = true;
            const e = err as {
              exitCode?: number;
              stderr?: string;
              stdout?: string;
              message?: string;
            };
            pipExitCode = e.exitCode;
            pipStderr = e.stderr || "";
            pipStdout = e.stdout || "";
            if (!pipStderr && !pipStdout) pipStderr = e.message || String(err);
          }

          if (pipFailed) {
            const detail = (pipStderr || pipStdout || "").trim().slice(0, 1500);
            const tip = isHeavy
              ? "\n\nTip: large ML packages (tensorflow, torch) often exceed E2B's free-tier disk/memory. Try `tensorflow-cpu` or switch the experiment to a NumPy implementation."
              : "";
            send({
              type: "stderr",
              text:
                `pip install failed${pipExitCode != null ? ` (exit ${pipExitCode})` : ""} for: ${toInstall.join(", ")}\n` +
                (detail || "(pip produced no stderr)") +
                tip,
            });
          }
        }

        send({ type: "status", text: "Executing..." });

        const execution = await sandbox.runCode(code, {
          language,
          // E2B's runCode default is ~60s, which is far too short for ML
          // workloads (TF import alone is 10-15s, training pushes it over).
          // Cap at 240s so the sandbox itself (280s) is still the hard limit.
          timeoutMs: 240_000,
          onStdout: (msg) => send({ type: "stdout", text: msg.line }),
          onStderr: (msg) => send({ type: "stderr", text: msg.line }),
          onResult: (result) => {
            if (result.png) {
              send({ type: "chart", imageData: result.png });
            } else if (result.jpeg) {
              send({ type: "chart", imageData: result.jpeg });
            } else if (result.text && result.isMainResult) {
              send({ type: "result", text: result.text });
            }
          },
          onError: (err) => {
            send({
              type: "error",
              text: `${err.name}: ${err.value}`,
              traceback: err.traceback,
            });
          },
        });

        // Final cleanup: if execution.error didn't fire via callback, emit it
        if (execution.error && !hasErrorAlreadyFlushed(execution)) {
          send({
            type: "error",
            text: `${execution.error.name}: ${execution.error.value}`,
            traceback: execution.error.traceback,
          });
        }

        const elapsedSec = (Date.now() - start) / 1000;
        send({ type: "done", elapsedSec });

        // Reconcile budget atomically:
        //   • If we used less than reserved → refund the difference.
        //   • If we used more → charge the overage (also FOR UPDATE).
        await reconcileBudget(admin, environmentId, reservedSeconds, elapsedSec);
      } catch (err) {
        const rawMsg =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "Unknown cloud error";
        // Translate cryptic E2B errors into something a student can act on.
        const elapsedSec = (Date.now() - start) / 1000;
        let friendly = rawMsg;
        if (/terminated|signal: killed|SIGKILL/i.test(rawMsg)) {
          friendly =
            `The sandbox was killed before your code finished (after ${elapsedSec.toFixed(1)}s). ` +
            `Most common cause: out-of-memory while training, or the run hit the cloud time limit. ` +
            `Try fewer epochs / a smaller model, or use \`tensorflow-cpu\` instead of \`tensorflow\`.`;
        } else if (/timed? ?out|timeout/i.test(rawMsg)) {
          friendly =
            `Cloud run timed out after ${elapsedSec.toFixed(1)}s. ` +
            `Reduce epochs / model size, or split the work into smaller cells.`;
        } else if (/exit status 2/i.test(rawMsg)) {
          friendly =
            `A sandbox command exited with status 2 (often "package not found"). ` +
            `Check the imports — the latest TensorFlow doesn't ship Python 3.13 wheels yet; try \`tensorflow-cpu\` or PyTorch.`;
        }
        send({ type: "error", text: `Cloud run failed: ${friendly}` });
        send({ type: "done", elapsedSec });
        // Reconcile even on failure so we don't permanently consume the
        // reservation when the run crashed in 2s.
        await reconcileBudget(admin, environmentId, reservedSeconds, elapsedSec);
      } finally {
        try {
          await sandbox?.kill();
        } catch {
          // ignore
        }
        controller.close();
      }
    },
    cancel() {
      // Client aborted — nothing special to do, the sandbox cleanup
      // runs in the finally block above when the callback returns.
    },
  });

  return sseResponse(stream);
}

// ─────────────────────────────────────────────────────────────────────
// Budget reconciliation
// ─────────────────────────────────────────────────────────────────────

let warnedNoServiceRole = false;
function warnMissingServiceRoleOnce() {
  if (warnedNoServiceRole) return;
  warnedNoServiceRole = true;
  console.warn(
    "[run-cloud] SUPABASE_SERVICE_ROLE_KEY is not set — cloud runs " +
      "will execute WITHOUT budget tracking. This is unsafe for " +
      "production. Set the key and run migration v5.",
  );
}

async function refundReservation(
  admin: SupabaseClient | null,
  envId: string,
  reservedSeconds: number,
) {
  if (!admin || reservedSeconds <= 0) return;
  try {
    await admin.rpc("refund_cloud_seconds", {
      p_env_id: envId,
      p_seconds: reservedSeconds,
    });
  } catch {
    // best-effort
  }
}

async function reconcileBudget(
  admin: SupabaseClient | null,
  envId: string,
  reservedSeconds: number,
  elapsedSec: number,
) {
  if (!admin) return;
  const actual = Math.max(1, Math.ceil(elapsedSec));
  if (actual === reservedSeconds) return;
  try {
    if (actual < reservedSeconds) {
      await admin.rpc("refund_cloud_seconds", {
        p_env_id: envId,
        p_seconds: reservedSeconds - actual,
      });
    } else {
      // Try to charge the overage. If it would exceed the limit the RPC
      // refuses — that's fine, we already let this run finish (the
      // alternative would be terminating mid-flight). Limit will catch
      // the *next* run.
      await admin.rpc("try_charge_cloud_seconds", {
        p_env_id: envId,
        p_seconds: actual - reservedSeconds,
      });
    }
  } catch {
    // best-effort
  }
}

function sseResponse(stream: ReadableStream): Response {
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // disable proxy buffering
    },
  });
}

/**
 * Heuristic: if the execution already produced an error via stderr output,
 * don't double-emit it. E2B sometimes calls `onError` twice for the same issue.
 */
function hasErrorAlreadyFlushed(_execution: { error?: unknown }) {
  // For now we never dedupe — onError and the post-execution error are
  // slightly different shapes. If duplicates become annoying, track a flag in
  // the callback and check here.
  return false;
}

/**
 * Map common Python module names to their pip package names where they differ.
 * Imports not in this map are pip-installed under the same name as the import.
 */
const IMPORT_TO_PIP: Record<string, string> = {
  cv2: "opencv-python",
  PIL: "pillow",
  yaml: "pyyaml",
  bs4: "beautifulsoup4",
  Crypto: "pycryptodome",
  sklearn: "scikit-learn",
  skimage: "scikit-image",
  serial: "pyserial",
  dateutil: "python-dateutil",
};

/**
 * Extract top-level Python imports from a code string with a comment- and
 * string-aware regex. Returns top-level package names only (e.g.
 * `from tensorflow.keras import X` → `tensorflow`). This isn't a full AST
 * parse but covers the cases that matter for pip-install routing.
 *
 * IMPORTANT: capture groups use `[ \t]` (not `\s`) so a single import
 * statement never spans newlines. An earlier version using `\s+` greedily
 * gobbled multiple statements together and produced garbage like
 *   `Input\n\n\ntf`
 * which then broke `pip install`.
 */
function extractTopLevelImports(code: string): string[] {
  // Strip strings & comments to avoid false positives like
  //   docstring = "import tensorflow as tf"
  const cleaned = code
    .replace(/#[^\n]*/g, "")
    .replace(/'''[\s\S]*?'''/g, "''")
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

  const found = new Set<string>();
  const isValidIdent = (s: string) => /^[A-Za-z_]\w*$/.test(s);

  // `import a` / `import a, b` / `import a as x` / `import a.b.c`
  // Capture stops at newline, semicolon, or comment marker.
  for (const m of cleaned.matchAll(/^[ \t]*import[ \t]+([^\n;#]+)/gm)) {
    for (const part of m[1].split(",")) {
      const name = part
        .trim()
        .split(/[ \t]+as[ \t]+/i)[0]
        .split(".")[0]
        .trim();
      if (isValidIdent(name)) found.add(name);
    }
  }
  // `from a.b import x` — module path is a single dotted identifier
  for (const m of cleaned.matchAll(
    /^[ \t]*from[ \t]+([A-Za-z_][\w.]*)[ \t]+import\b/gm,
  )) {
    const name = m[1].split(".")[0].trim();
    if (isValidIdent(name)) found.add(name);
  }
  return [...found];
}

/**
 * Packages that ship preinstalled in E2B's code-interpreter image so we can
 * skip a pip install roundtrip.
 */
const PREINSTALLED = new Set([
  "numpy",
  "pandas",
  "matplotlib",
  "seaborn",
  "scipy",
  "sympy",
  "scikit-learn",
  "sklearn",
  "statsmodels",
  "requests",
  "pillow",
  "pil",
  "networkx",
  "nltk",
  "plotly",
  "bokeh",
  "ipython",
  "jupyter",
  "tqdm",
  "beautifulsoup4",
  "bs4",
  "lxml",
  "openpyxl",
  "xlrd",
]);
