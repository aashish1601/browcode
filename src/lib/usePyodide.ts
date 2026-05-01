"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface PyodideOutput {
  type: "stdout" | "stderr" | "result" | "error" | "chart";
  text?: string;
  imageData?: string;
  traceback?: string;
}

export interface UsePyodideReturn {
  status: "idle" | "loading" | "ready" | "running" | "error";
  loadingMessage: string;
  outputs: PyodideOutput[];
  runCode: (code: string) => void;
  interrupt: () => void;
  loadFile: (name: string, url: string) => void;
  writeFile: (name: string, content: string) => void;
  clearOutputs: () => void;
  findImports: (code: string) => Promise<string[]>;
}

// ─────────────────────────────────────────────────────────────────────
// Infinite-loop protection
// ─────────────────────────────────────────────────────────────────────
//
// MAX_RUN_MS is the hard upper bound on a single browser execution.
// Past this point we assume the student wrote `while True:` (or a
// runaway recursion / huge numpy op) and forcibly stop.
//
// We try three escalating moves to stop a stuck run:
//   1. SIGINT via the SAB interrupt buffer (raises KeyboardInterrupt
//      at the next Python opcode). Works for pure-Python loops.
//   2. After GRACE_AFTER_INTERRUPT_MS, if the run hasn't reported
//      finished, we terminate the worker (kills C extensions too).
//   3. After terminate, we respawn a fresh worker so the student can
//      run again — without a page reload.
//
// MAX_RUN_MS is generous (60s) because Pyodide installs and matplotlib
// renders can legitimately take 20-30s on slow connections / phones.
const MAX_RUN_MS = 60_000;
const GRACE_AFTER_INTERRUPT_MS = 2_000;

/**
 * Hook that manages a Pyodide Web Worker.
 * The worker is only created once `enabled` is true, so you can
 * wait until the environment config is loaded before starting.
 */
export function usePyodide(
  packages: string[],
  enabled: boolean = true,
): UsePyodideReturn {
  const workerRef = useRef<Worker | null>(null);
  const [status, setStatus] = useState<UsePyodideReturn["status"]>("idle");
  const [loadingMessage, setLoadingMessage] = useState("");
  const [outputs, setOutputs] = useState<PyodideOutput[]>([]);
  const runIdRef = useRef(0);
  const initializedRef = useRef(false);

  // Watchdog timer + a "did interrupt land" timer.
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const killTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runActiveRef = useRef(false);

  // Pending find-imports promises, keyed by request id
  const importPromisesRef = useRef<Map<string, (mods: string[]) => void>>(
    new Map(),
  );

  // Stable reference to packages so the effect doesn't re-run on every render
  const packagesRef = useRef(packages);
  packagesRef.current = packages;

  // Track the current set of files on the virtual FS so we can re-hydrate
  // them after a forced worker restart (when we kill a runaway program,
  // we lose the in-memory FS).
  const filesRef = useRef<Map<string, string>>(new Map());

  const clearTimers = useCallback(() => {
    if (watchdogRef.current) {
      clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (killTimerRef.current) {
      clearTimeout(killTimerRef.current);
      killTimerRef.current = null;
    }
  }, []);

  /** Build a fresh worker and wire its message handler. */
  const spawnWorker = useCallback((): Worker => {
    const worker = new Worker("/pyodide-worker.js");

    worker.onmessage = (event) => {
      const msg = event.data;

      switch (msg.type) {
        case "init-progress":
          setLoadingMessage(msg.message);
          break;
        case "init-done":
          setStatus("ready");
          setLoadingMessage("");
          // Re-hydrate any files we held across a respawn.
          for (const [name, content] of filesRef.current) {
            worker.postMessage({ type: "writeFile", name, content });
          }
          break;
        case "init-error":
          setStatus("error");
          setLoadingMessage(`Failed: ${msg.error}`);
          break;
        case "stdout":
          setOutputs((prev) => [...prev, { type: "stdout", text: msg.text }]);
          break;
        case "stderr":
          setOutputs((prev) => [...prev, { type: "stderr", text: msg.text }]);
          break;
        case "result":
          if (msg.value) {
            setOutputs((prev) => [...prev, { type: "result", text: msg.value }]);
          }
          runActiveRef.current = false;
          clearTimers();
          setStatus("ready");
          break;
        case "error":
          setOutputs((prev) => [
            ...prev,
            { type: "error", text: msg.error, traceback: msg.traceback },
          ]);
          runActiveRef.current = false;
          clearTimers();
          setStatus("ready");
          break;
        case "chart":
          setOutputs((prev) => [
            ...prev,
            { type: "chart", imageData: msg.imageData },
          ]);
          break;
        case "imports": {
          const resolver = importPromisesRef.current.get(msg.id);
          if (resolver) {
            resolver(Array.isArray(msg.imports) ? msg.imports : []);
            importPromisesRef.current.delete(msg.id);
          }
          break;
        }
      }
    };

    return worker;
  }, [clearTimers]);

  /**
   * Forcibly kill the current worker and start a fresh one. Called when
   * a run blew past our deadline AND ignored the soft interrupt — the
   * only remaining move is to restart the runtime.
   */
  const hardRestart = useCallback(
    (reason: string) => {
      try {
        workerRef.current?.terminate();
      } catch {
        // ignore
      }
      runActiveRef.current = false;
      clearTimers();
      setOutputs((prev) => [
        ...prev,
        {
          type: "error",
          text: `${reason} The Python runtime has been restarted; your code/files are preserved but variables are cleared.`,
        },
      ]);
      setStatus("loading");
      setLoadingMessage("Restarting Python runtime...");
      const worker = spawnWorker();
      workerRef.current = worker;
      worker.postMessage({ type: "init", packages: packagesRef.current });
    },
    [clearTimers, spawnWorker],
  );

  // ─────────────────────────────────────────────────────────────
  // Initial mount
  // ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || initializedRef.current) return;
    initializedRef.current = true;

    const worker = spawnWorker();
    workerRef.current = worker;

    setStatus("loading");
    worker.postMessage({ type: "init", packages: packagesRef.current });

    return () => {
      clearTimers();
      worker.terminate();
      workerRef.current = null;
    };
  }, [enabled, spawnWorker, clearTimers]);

  // ─────────────────────────────────────────────────────────────
  // Public API
  // ─────────────────────────────────────────────────────────────
  const runCode = useCallback(
    (code: string) => {
      if (!workerRef.current) return;
      setStatus("running");
      runActiveRef.current = true;
      clearTimers();

      const id = String(++runIdRef.current);
      workerRef.current.postMessage({ type: "run", id, code });

      // Watchdog: if the run is still going after MAX_RUN_MS, send a
      // SIGINT and start the kill timer.
      watchdogRef.current = setTimeout(() => {
        if (!runActiveRef.current) return;
        // Soft interrupt first.
        workerRef.current?.postMessage({ type: "interrupt" });
        // If interrupt hasn't been observed quickly, the runtime is
        // truly stuck (e.g. inside a non-interruptible C extension or
        // SharedArrayBuffer is unavailable in this browser). Hard-kill.
        killTimerRef.current = setTimeout(() => {
          if (!runActiveRef.current) return;
          hardRestart(
            `Run exceeded ${MAX_RUN_MS / 1000}s and didn't respond to interrupt — likely an infinite loop or a runaway computation.`,
          );
        }, GRACE_AFTER_INTERRUPT_MS);
      }, MAX_RUN_MS);
    },
    [clearTimers, hardRestart],
  );

  const interrupt = useCallback(() => {
    if (!runActiveRef.current) return;
    workerRef.current?.postMessage({ type: "interrupt" });
    // Same backstop as the watchdog: if interrupt doesn't land in
    // GRACE_AFTER_INTERRUPT_MS, we hard-restart so the user isn't
    // permanently stuck staring at a frozen Stop button.
    if (killTimerRef.current) clearTimeout(killTimerRef.current);
    killTimerRef.current = setTimeout(() => {
      if (!runActiveRef.current) return;
      hardRestart(
        "Interrupt didn't land within 2s — restarting Python so you can keep working.",
      );
    }, GRACE_AFTER_INTERRUPT_MS);
  }, [hardRestart]);

  const loadFile = useCallback((name: string, url: string) => {
    workerRef.current?.postMessage({ type: "loadFile", name, url });
  }, []);

  const writeFile = useCallback((name: string, content: string) => {
    filesRef.current.set(name, content);
    workerRef.current?.postMessage({ type: "writeFile", name, content });
  }, []);

  const clearOutputs = useCallback(() => {
    setOutputs([]);
  }, []);

  const findImports = useCallback((code: string): Promise<string[]> => {
    return new Promise((resolve) => {
      if (!workerRef.current) {
        resolve([]);
        return;
      }
      const id = `imp-${++runIdRef.current}`;
      importPromisesRef.current.set(id, resolve);
      workerRef.current.postMessage({ type: "find-imports", id, code });
      // Safety timeout: never hang the UI
      setTimeout(() => {
        if (importPromisesRef.current.has(id)) {
          importPromisesRef.current.delete(id);
          resolve([]);
        }
      }, 3000);
    });
  }, []);

  return {
    status,
    loadingMessage,
    outputs,
    runCode,
    interrupt,
    loadFile,
    writeFile,
    clearOutputs,
    findImports,
  };
}
