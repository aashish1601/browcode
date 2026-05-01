/**
 * executionRouter — decides whether Python code should run in the browser
 * (via Pyodide / WebAssembly) or in a cloud sandbox.
 *
 * The browser sandbox has hard limits: no OS threads, no subprocesses, no
 * native GUI toolkits, no raw sockets. When a student imports something that
 * needs any of those, we route the run to cloud.
 *
 * Phase F/G in the roadmap uses this for DETECTION + UI only — the actual
 * cloud call is stubbed (Phase C/D/E land later).
 */

export type ExecutionMode = "auto" | "browser" | "cloud";

export type RouteDecision =
  | { target: "browser"; reason: null; blockedModules: [] }
  | {
      target: "cloud";
      reason:
        | "forced-by-teacher"
        | "browser-incompatible-imports"
        | "runtime-fallback";
      blockedModules: string[];
    };

/**
 * Top-level module names that cannot run in the browser sandbox.
 * Grouped so we can surface meaningful reasons in the UI.
 */
export const BROWSER_BLOCKED: Record<string, string> = {
  // OS threads / processes
  threading: "OS threads aren't available in the browser sandbox",
  multiprocessing: "Subprocesses can't be spawned in the browser",
  subprocess: "Subprocesses can't be spawned in the browser",
  concurrent: "Thread/process pools need OS-level threads",

  // GUI toolkits
  tkinter: "GUI toolkits need a native window system",
  turtle: "Turtle graphics need a native window (use matplotlib instead)",
  pygame: "Pygame needs native graphics & audio APIs",
  PyQt5: "Qt needs a native window system",
  PyQt6: "Qt needs a native window system",
  PySide2: "Qt needs a native window system",
  PySide6: "Qt needs a native window system",
  tkinter_ttk: "GUI toolkits need a native window system",

  // Raw networking
  socket: "Raw TCP/UDP sockets aren't exposed to the browser (use pyodide.http)",
  socketserver: "Server sockets aren't available in the browser",
  ssl: "Low-level SSL sockets aren't available in the browser",
  smtplib: "SMTP uses raw sockets, not available in the browser",
  ftplib: "FTP uses raw sockets, not available in the browser",
  telnetlib: "Telnet uses raw sockets, not available in the browser",

  // Native-heavy / OS-specific
  ctypes: "Loading native shared libraries isn't supported in the browser",
  fcntl: "POSIX file control isn't available in the browser",
  signal: "POSIX signals aren't available in the browser",
  pty: "Pseudo-terminals aren't available in the browser",
  mmap: "Memory-mapped files aren't available in the browser",
  readline: "Interactive readline isn't meaningful in the browser",

  // Heavy ML / native builds that don't have Pyodide wheels
  torch: "PyTorch doesn't have a WebAssembly build",
  pytorch: "PyTorch doesn't have a WebAssembly build",
  tensorflow: "TensorFlow doesn't have a WebAssembly build",
  cv2: "OpenCV isn't available as a Pyodide package yet",

  // DB drivers that need native sockets
  psycopg2: "Postgres driver needs native sockets (use the REST API)",
  mysql: "MySQL driver needs native sockets (use the REST API)",
  pymongo: "MongoDB driver needs native sockets (use the REST API)",
};

/**
 * Modules that ALSO can't run in the cloud sandbox, because E2B (and any
 * similar headless Linux VM) has no display server. These need a desktop
 * environment — running locally or behind a full VNC/noVNC pipeline, which
 * we don't currently ship.
 *
 * Used to decide whether the "Run in Cloud" button is worth showing.
 */
export const CLOUD_ALSO_BLOCKED: Set<string> = new Set([
  "tkinter",
  "tkinter_ttk",
  "turtle",
  "pygame",
  "PyQt5",
  "PyQt6",
  "PySide2",
  "PySide6",
  "kivy",
  "wx", // wxPython
  "wxPython",
]);

/** True if none of the blocked modules can even be fixed by cloud execution. */
export function isFullyGuiBlocked(blockedModules: string[]): boolean {
  if (blockedModules.length === 0) return false;
  return blockedModules.every((m) => CLOUD_ALSO_BLOCKED.has(m));
}

/** Split blocked modules into ones cloud can fix and ones it can't. */
export function partitionBlocked(blockedModules: string[]): {
  cloudCanFix: string[];
  cloudAlsoBlocked: string[];
} {
  const cloudCanFix: string[] = [];
  const cloudAlsoBlocked: string[] = [];
  for (const m of blockedModules) {
    if (CLOUD_ALSO_BLOCKED.has(m)) cloudAlsoBlocked.push(m);
    else cloudCanFix.push(m);
  }
  return { cloudCanFix, cloudAlsoBlocked };
}

/**
 * Runtime error patterns that indicate a browser-sandbox limitation.
 * Used by Phase G (runtime fallback) when code passes static analysis
 * but fails once it actually tries to open a socket / spawn a thread etc.
 */
const RUNTIME_FALLBACK_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /WASM_NO_THREAD/i, reason: "Code tried to use OS threads" },
  { pattern: /WebAssembly.*fork/i, reason: "Code tried to fork a process" },
  {
    pattern: /OSError:\s*\[Errno 138\]/i,
    reason: "Function is not implemented in the browser",
  },
  { pattern: /BlockingIOError/i, reason: "Raw socket operation not supported" },
  {
    pattern: /no display name and no \$DISPLAY/i,
    reason: "GUI toolkit needs a display",
  },
  {
    pattern: /ModuleNotFoundError:\s*No module named ['"](torch|tensorflow|cv2)['"]/i,
    reason: "Package doesn't have a browser build",
  },
];

/**
 * Check whether an error message/traceback suggests the code hit a browser
 * sandbox limit and should be retried in the cloud.
 */
export function shouldFallbackToCloud(errorText: string): {
  fallback: boolean;
  reason: string | null;
} {
  if (!errorText) return { fallback: false, reason: null };
  for (const { pattern, reason } of RUNTIME_FALLBACK_PATTERNS) {
    if (pattern.test(errorText)) return { fallback: true, reason };
  }
  return { fallback: false, reason: null };
}

/**
 * Decide where a piece of code should execute.
 *
 * @param imports     top-level module names detected by the AST scanner
 * @param envMode     teacher's configured preference for the environment
 */
export function routeExecution(
  imports: string[],
  envMode: ExecutionMode = "auto",
): RouteDecision {
  if (envMode === "browser") {
    return { target: "browser", reason: null, blockedModules: [] };
  }
  if (envMode === "cloud") {
    return {
      target: "cloud",
      reason: "forced-by-teacher",
      blockedModules: [],
    };
  }

  const blocked = imports.filter((m) => m in BROWSER_BLOCKED);
  if (blocked.length > 0) {
    return {
      target: "cloud",
      reason: "browser-incompatible-imports",
      blockedModules: blocked,
    };
  }
  return { target: "browser", reason: null, blockedModules: [] };
}

/** Human-friendly explanation for a blocked module */
export function explainBlockedModule(mod: string): string {
  return BROWSER_BLOCKED[mod] ?? `${mod} isn't available in the browser sandbox`;
}
