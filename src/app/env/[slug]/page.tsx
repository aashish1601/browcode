"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useParams } from "next/navigation";
import dynamic from "next/dynamic";
import Header from "@/components/Header";
import OutputPanel from "@/components/OutputPanel";
import { usePyodide } from "@/lib/usePyodide";
import { useCloudRun } from "@/lib/useCloudRun";
import { getAnonSessionId } from "@/lib/auth";
import {
  getEnvironment,
  getSession,
  saveSession,
  sendHeartbeat,
} from "@/lib/store";
import type { Environment, Task } from "@/lib/types";
import {
  routeExecution,
  shouldFallbackToCloud,
  explainBlockedModule,
  partitionBlocked,
  isFullyGuiBlocked,
  CLOUD_ALSO_BLOCKED,
} from "@/lib/executionRouter";
import {
  Play,
  Square,
  Trash2,
  Share2,
  Loader2,
  Check,
  ChevronRight,
  Lightbulb,
  CheckCircle2,
  Circle,
  CircleDot,
  X,
  Cloud,
  Cpu,
  Zap,
  AlertTriangle,
  BookOpen,
  Code2,
  Terminal,
} from "lucide-react";

const CodeEditor = dynamic(() => import("@/components/CodeEditor"), {
  ssr: false,
});

export default function EnvironmentPage() {
  const params = useParams();
  const slug = params.slug as string;

  const [env, setEnv] = useState<Environment | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const codeRef = useRef("");

  const [packages, setPackages] = useState<string[]>([]);
  const [envReady, setEnvReady] = useState(false);

  // Task state
  const [activeTaskIndex, setActiveTaskIndex] = useState(0);
  const [taskCodeMap, setTaskCodeMap] = useState<Record<string, string>>({});
  const [completedTaskIds, setCompletedTaskIds] = useState<string[]>([]);
  const [hintsRevealed, setHintsRevealed] = useState(0);
  const [showInstructions, setShowInstructions] = useState(true);

  // Mobile view tab — only meaningful below the `lg` breakpoint, where the
  // three panels (instructions / editor / output) can't all fit. On lg+
  // this state is ignored and all visible panels render side-by-side.
  // `editor` is the default landing tab because that's the verb the page
  // exists for; we auto-flip to `output` when a run starts so students
  // see results without an extra tap.
  type MobileView = "instructions" | "editor" | "output";
  const [mobileView, setMobileView] = useState<MobileView>("editor");

  // ── Cloud-mode alert (set when code needs cloud execution) ──
  const [cloudAlert, setCloudAlert] = useState<{
    source: "static" | "runtime" | "forced";
    title: string;
    detail: string;
    blockedModules: string[];
  } | null>(null);

  const hasTasks = env && env.tasks.length > 0;
  const activeTask: Task | null =
    hasTasks ? env.tasks[activeTaskIndex] || null : null;

  // ── Load environment ──
  useEffect(() => {
    async function loadEnv() {
      const found = await getEnvironment(slug);
      if (!found) {
        setNotFound(true);
        return;
      }
      setEnv(found);
      setPackages(found.packages);

      const anonId = getAnonSessionId();
      const session = await getSession(found.id, anonId);

      if (found.tasks.length > 0) {
        const savedTaskCode = session?.taskCodeMap || {};
        setTaskCodeMap(savedTaskCode);
        setCompletedTaskIds(session?.completedTaskIds || []);

        const currentTaskId = session?.currentTaskId;
        const taskIndex = currentTaskId
          ? found.tasks.findIndex((t) => t.id === currentTaskId)
          : 0;
        setActiveTaskIndex(taskIndex >= 0 ? taskIndex : 0);

        const firstTask = found.tasks[taskIndex >= 0 ? taskIndex : 0];
        const initialCode =
          savedTaskCode[firstTask.id] || firstTask.starterCode;
        setCode(initialCode);
        codeRef.current = initialCode;
      } else {
        const initialCode = session?.code || found.starterCode;
        setCode(initialCode);
        codeRef.current = initialCode;
      }

      setEnvReady(true);
    }
    loadEnv();
  }, [slug]);

  // When the teacher forces "cloud" we skip loading Pyodide entirely so
  // students on that env don't pay the ~15MB download.
  const needsPyodide = !env || env.executionMode !== "cloud";

  const {
    status,
    loadingMessage,
    outputs: browserOutputs,
    runCode,
    interrupt: browserInterrupt,
    writeFile,
    clearOutputs: clearBrowserOutputs,
    findImports,
  } = usePyodide(packages, envReady && needsPyodide);

  const {
    status: cloudStatus,
    statusMessage: cloudStatusMessage,
    outputs: cloudOutputs,
    runCloud,
    interrupt: cloudInterruptHook,
    clearOutputs: clearCloudOutputs,
  } = useCloudRun(env?.id, slug);

  // Tracks which runtime the last/current run uses — drives which output
  // list is shown and where Stop/Clear dispatch to.
  const [activeRuntime, setActiveRuntime] = useState<"browser" | "cloud">(
    "browser",
  );

  const outputs = activeRuntime === "cloud" ? cloudOutputs : browserOutputs;

  const clearOutputs = useCallback(() => {
    clearBrowserOutputs();
    clearCloudOutputs();
  }, [clearBrowserOutputs, clearCloudOutputs]);

  const interrupt = useCallback(() => {
    if (cloudStatus === "running") cloudInterruptHook();
    browserInterrupt();
  }, [cloudStatus, cloudInterruptHook, browserInterrupt]);

  // Load environment files into the browser virtual FS once Pyodide is ready
  const filesLoaded = useRef(false);
  useEffect(() => {
    if (status !== "ready" || !env || filesLoaded.current) return;
    filesLoaded.current = true;
    for (const file of env.files) {
      writeFile(file.name, file.content);
    }
  }, [status, env, writeFile]);

  // ── Build a sanitized snapshot of task state to send to Supabase ──
  // Re-publishing an env destroys + recreates task rows with new UUIDs, so any
  // task IDs we still hold from a stale render must be dropped before saving.
  const buildTaskSnapshot = useCallback(
    (codeForActiveTask: string) => {
      if (!env) return { currentTaskId: null, taskCodeMap: {}, completedTaskIds: [] };
      const validIds = new Set(env.tasks.map((t) => t.id));
      const sanitizedTaskCodeMap: Record<string, string> = {};
      for (const [taskId, code] of Object.entries(taskCodeMap)) {
        if (validIds.has(taskId)) sanitizedTaskCodeMap[taskId] = code;
      }
      if (activeTask && validIds.has(activeTask.id)) {
        sanitizedTaskCodeMap[activeTask.id] = codeForActiveTask;
      }
      return {
        currentTaskId:
          activeTask && validIds.has(activeTask.id) ? activeTask.id : null,
        taskCodeMap: sanitizedTaskCodeMap,
        completedTaskIds: completedTaskIds.filter((id) => validIds.has(id)),
      };
    },
    [env, activeTask, taskCodeMap, completedTaskIds],
  );

  // ── Heartbeat (every 15s) ──
  useEffect(() => {
    if (!env) return;
    const anonId = getAnonSessionId();

    const beat = () => {
      const snap = buildTaskSnapshot(codeRef.current);
      void sendHeartbeat(env.id, anonId, {
        currentTaskId: snap.currentTaskId,
        currentTaskTitle: snap.currentTaskId ? activeTask?.title || "" : "",
        hasError: false,
        errorMessage: "",
      });
    };

    beat();
    const interval = setInterval(beat, 15_000);
    return () => clearInterval(interval);
  }, [env, activeTask, buildTaskSnapshot]);

  // ── Auto-save every 30s ──
  useEffect(() => {
    if (!env) return;
    const anonId = getAnonSessionId();
    const interval = setInterval(() => {
      if (codeRef.current) {
        const snap = buildTaskSnapshot(codeRef.current);
        void saveSession(env.id, codeRef.current, anonId, snap);
      }
    }, 30_000);
    return () => clearInterval(interval);
  }, [env, buildTaskSnapshot]);

  // ── Task switching ──
  const switchTask = useCallback(
    (index: number) => {
      if (!env || !hasTasks) return;
      // Save current code to map
      if (activeTask) {
        setTaskCodeMap((prev) => ({
          ...prev,
          [activeTask.id]: codeRef.current,
        }));
      }

      const task = env.tasks[index];
      if (!task) return;

      setActiveTaskIndex(index);
      setHintsRevealed(0);
      clearOutputs();

      const savedCode = taskCodeMap[task.id] || task.starterCode;
      setCode(savedCode);
      codeRef.current = savedCode;
    },
    [env, hasTasks, activeTask, taskCodeMap, clearOutputs]
  );

  const handleCodeChange = useCallback(
    (newCode: string) => {
      setCode(newCode);
      codeRef.current = newCode;
    },
    []
  );

  const persistRun = useCallback(
    (c: string) => {
      if (!env) return;
      const anonId = getAnonSessionId();
      void saveSession(env.id, c, anonId, buildTaskSnapshot(c));
    },
    [env, buildTaskSnapshot],
  );

  /** Explicitly run a snippet in the E2B cloud sandbox. */
  const handleRunCloud = useCallback(
    async (codeToRun?: string) => {
      const c = codeToRun || codeRef.current;
      if (!c.trim() || !env) return;
      clearOutputs();
      setActiveRuntime("cloud");
      persistRun(c);
      setMobileView("output");
      await runCloud(c, env.packages, env.files);
    },
    [env, runCloud, persistRun, clearOutputs],
  );

  /**
   * Main dispatch:
   *   • executionMode === "cloud"   → run cloud (no browser fallback)
   *   • executionMode === "browser" → run browser unconditionally
   *   • executionMode === "auto"    → scan imports; if blocked, show notice
   *                                    banner (with a working "Run in Cloud"
   *                                    button), then keep running in browser
   *                                    for partial output.
   */
  const handleRun = useCallback(
    async (codeToRun?: string) => {
      const c = codeToRun || codeRef.current;
      if (!c.trim() || !env) return;
      setCloudAlert(null);
      clearOutputs();

      // ── Python-only: static analysis + routing ──
      if (env.language === "python") {
        if (env.executionMode === "cloud") {
          setActiveRuntime("cloud");
          persistRun(c);
          await runCloud(c, env.packages, env.files);
          return;
        }

        if (env.executionMode === "auto") {
          const imports = await findImports(c);
          const decision = routeExecution(imports, env.executionMode);
          if (decision.target === "cloud") {
            const fullyGui = isFullyGuiBlocked(decision.blockedModules);
            const { cloudCanFix, cloudAlsoBlocked } = partitionBlocked(
              decision.blockedModules,
            );

            let title: string;
            let detail: string;

            if (fullyGui) {
              title = "This code needs a desktop environment";
              detail =
                "GUI toolkits like tkinter, pygame, and PyQt draw native windows — the browser and our cloud sandbox are both headless, so there's no screen to draw on. Run this on your computer, or switch to matplotlib for plots and ipywidgets for interactive controls.";
            } else if (cloudAlsoBlocked.length > 0) {
              title = "Some features can't run here at all";
              detail = `Cloud mode can run ${cloudCanFix.join(", ")}, but ${cloudAlsoBlocked.join(
                ", ",
              )} needs a desktop environment with a display server — neither browser nor cloud has one. Run locally for the GUI parts.`;
            } else {
              title = "Some features need cloud mode";
              detail =
                "Parts of your code use features that only work in cloud mode. The browser will run what it can — click \"Run in Cloud\" above to execute the full thing.";
            }

            setCloudAlert({
              source: "static",
              title,
              detail,
              blockedModules: decision.blockedModules,
            });
            // fall through — still run in browser for partial output
          }
        }
      }

      setActiveRuntime("browser");
      runCode(c);
      persistRun(c);
      // Auto-switch to the output tab on mobile so the student doesn't
      // think nothing happened when they tap Run.
      setMobileView("output");
    },
    [
      runCode,
      runCloud,
      clearOutputs,
      env,
      findImports,
      persistRun,
    ],
  );

  // ── Check task completion from output ──
  useEffect(() => {
    if (!activeTask || !activeTask.expectedOutput) return;
    const fullOutput = outputs
      .filter((o) => o.type === "stdout" || o.type === "result")
      .map((o) => o.text)
      .join("\n");
    if (
      fullOutput.includes(activeTask.expectedOutput) &&
      !completedTaskIds.includes(activeTask.id)
    ) {
      setCompletedTaskIds((prev) => [...prev, activeTask.id]);
    }
  }, [outputs, activeTask, completedTaskIds]);

  const markTaskComplete = () => {
    if (!activeTask || completedTaskIds.includes(activeTask.id)) return;
    setCompletedTaskIds((prev) => [...prev, activeTask.id]);
  };

  const goToNextTask = () => {
    if (!env || activeTaskIndex >= env.tasks.length - 1) return;
    switchTask(activeTaskIndex + 1);
  };

  const handleShare = () => {
    const url = window.location.href;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // ── Report errors via heartbeat ──
  useEffect(() => {
    if (!env) return;
    const hasError = outputs.some((o) => o.type === "error");
    const errorMsg = outputs
      .filter((o) => o.type === "error")
      .map((o) => o.text)
      .join("\n")
      .slice(0, 200);

    if (hasError) {
      const validIds = new Set(env.tasks.map((t) => t.id));
      const safeTaskId =
        activeTask && validIds.has(activeTask.id) ? activeTask.id : null;
      void sendHeartbeat(env.id, getAnonSessionId(), {
        currentTaskId: safeTaskId,
        currentTaskTitle: safeTaskId ? activeTask?.title || "" : "",
        hasError: true,
        errorMessage: errorMsg,
      });
    }
  }, [outputs, env, activeTask]);

  // ── Phase G: runtime fallback detection ──
  // Only relevant for browser runs. If the code ran in the browser but hit
  // a sandbox limit (threads, sockets, native libs) we catch that here and
  // surface a banner with a working "Run in Cloud" button.
  useEffect(() => {
    if (cloudAlert || !env || activeRuntime !== "browser") return;
    const errors = browserOutputs
      .filter((o) => o.type === "error")
      .map((o) => `${o.text || ""}\n${o.traceback || ""}`)
      .join("\n");
    if (!errors) return;

    const { fallback, reason } = shouldFallbackToCloud(errors);
    if (fallback) {
      setCloudAlert({
        source: "runtime",
        title: "Your code hit a browser sandbox limit",
        detail:
          reason ||
          "This operation isn't available in the browser. Click \"Run in Cloud\" to try again with a full Python runtime.",
        blockedModules: [],
      });
    }
  }, [browserOutputs, env, cloudAlert, activeRuntime]);

  // ── 404 / Loading ──
  if (notFound) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <h1 className="mb-2 text-4xl font-bold text-[#f38ba8]">404</h1>
            <p className="text-[#6c7086]">Environment not found.</p>
            <p className="mt-1 text-sm text-[#585b70]">
              The link may be incorrect or the environment was deleted.
            </p>
          </div>
        </main>
      </>
    );
  }

  if (!env) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
        </main>
      </>
    );
  }

  // Loading overlay only for Pyodide — cloud-forced envs skip it entirely.
  const isLoading =
    needsPyodide && (status === "loading" || status === "idle");
  const isBrowserRunning = status === "running";
  const isCloudRunning = cloudStatus === "running";
  const isRunning = isBrowserRunning || isCloudRunning;
  const isReady = needsPyodide ? status === "ready" : true;
  const isCurrentTaskComplete = activeTask
    ? completedTaskIds.includes(activeTask.id)
    : false;
  const isLastTask = hasTasks && activeTaskIndex === env.tasks.length - 1;

  return (
    <>
      <Header />

      {/* Loading overlay */}
      {isLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#11111b]/90 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-[#313244] bg-[#1e1e2e] p-10 shadow-2xl">
            <div className="h-16 w-16 animate-spin rounded-full border-4 border-[#313244] border-t-[#89b4fa]" />
            <div className="text-center">
              <h2 className="mb-1 text-lg font-semibold text-[#cdd6f4]">
                Setting up your environment
              </h2>
              <p className="text-sm text-[#89b4fa]">
                {loadingMessage || "Initializing..."}
              </p>
            </div>
            <div className="w-64">
              <div className="h-1.5 overflow-hidden rounded-full bg-[#313244]">
                <div
                  className="h-full animate-pulse rounded-full bg-[#89b4fa]"
                  style={{ width: "60%" }}
                />
              </div>
            </div>
            <p className="text-xs text-[#585b70]">
              First load downloads Python (~15MB, cached after).
            </p>
          </div>
        </div>
      )}

      {/* ── Task Steps Bar (only if tasks exist) ── */}
      {hasTasks && (
        <div className="border-b border-[#313244] bg-[#181825]">
          <div className="mx-auto flex max-w-[1800px] items-center gap-1 overflow-x-auto px-4 py-2">
            {env.tasks.map((task, i) => {
              const isActive = i === activeTaskIndex;
              const isCompleted = completedTaskIds.includes(task.id);
              return (
                <button
                  key={task.id}
                  onClick={() => switchTask(i)}
                  className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    isActive
                      ? "bg-[#89b4fa] text-[#1e1e2e]"
                      : isCompleted
                        ? "bg-[#313244] text-[#a6e3a1]"
                        : "bg-[#313244]/50 text-[#6c7086] hover:bg-[#313244] hover:text-[#cdd6f4]"
                  }`}
                >
                  {isCompleted ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : isActive ? (
                    <CircleDot className="h-3.5 w-3.5" />
                  ) : (
                    <Circle className="h-3.5 w-3.5" />
                  )}
                  {task.title}
                </button>
              );
            })}
            <div className="ml-auto shrink-0 text-xs text-[#585b70]">
              {completedTaskIds.length}/{env.tasks.length} completed
            </div>
          </div>
        </div>
      )}

      {/* ── Toolbar ── */}
      {/* On mobile we let the row wrap so Run/Stop never gets pushed
          off-screen by a long environment name. On `sm:` and up we
          revert to the original single-line h-12 layout. */}
      <div className="border-b border-[#313244] bg-[#181825]">
        <div className="mx-auto flex max-w-[1800px] flex-wrap items-center justify-between gap-y-1.5 px-3 py-2 sm:h-12 sm:flex-nowrap sm:gap-y-0 sm:px-4 sm:py-0">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <h2 className="truncate text-sm font-semibold text-[#cdd6f4]">
              {env.name}
            </h2>
            <ExecutionBadge mode={env.executionMode} />
            {env.packages.length > 0 && (
              <div className="hidden items-center gap-1 lg:flex">
                {env.packages.slice(0, 3).map((pkg) => (
                  <span
                    key={pkg}
                    className="rounded bg-[#313244] px-1.5 py-0.5 text-[10px] text-[#a6adc8]"
                  >
                    {pkg}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {isRunning ? (
              <button
                onClick={interrupt}
                className="flex items-center gap-1.5 rounded-md bg-[#f38ba8] px-2.5 py-1.5 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#eba0ac] sm:px-3"
              >
                <Square className="h-3 w-3" />
                Stop
              </button>
            ) : (
              <button
                onClick={() => handleRun()}
                disabled={!isReady}
                className="flex items-center gap-1.5 rounded-md bg-[#a6e3a1] px-2.5 py-1.5 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#94e2d5] disabled:opacity-40 sm:px-3"
              >
                <Play className="h-3 w-3" />
                Run
              </button>
            )}

            {/* Mark Complete / Next Task — text labels collapse on
                mobile so Run/Stop+Next/Done all fit on one row. */}
            {hasTasks && (
              <>
                {!isCurrentTaskComplete ? (
                  <button
                    onClick={markTaskComplete}
                    className="flex items-center gap-1.5 rounded-md border border-[#a6e3a1]/30 px-2 py-1.5 text-xs text-[#a6e3a1] transition-colors hover:bg-[#a6e3a1]/10 sm:px-2.5"
                    title="Mark task done"
                  >
                    <Check className="h-3 w-3" />
                    <span className="hidden sm:inline">Mark Done</span>
                  </button>
                ) : !isLastTask ? (
                  <button
                    onClick={goToNextTask}
                    className="flex items-center gap-1.5 rounded-md bg-[#89b4fa] px-2 py-1.5 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec] sm:px-2.5"
                    title="Next task"
                  >
                    <span className="hidden sm:inline">Next Task</span>
                    <ChevronRight className="h-3 w-3" />
                  </button>
                ) : (
                  <span className="flex items-center gap-1.5 rounded-md bg-[#a6e3a1]/10 px-2 py-1.5 text-xs text-[#a6e3a1] sm:px-2.5">
                    <CheckCircle2 className="h-3 w-3" />
                    <span className="hidden sm:inline">All Done!</span>
                  </span>
                )}
              </>
            )}

            <button
              onClick={() => clearOutputs()}
              className="rounded-md px-2 py-1.5 text-[#6c7086] transition-colors hover:bg-[#313244] hover:text-[#cdd6f4]"
              title="Clear output"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>

            <div className="mx-1 hidden h-5 w-px bg-[#313244] sm:block" />

            <button
              onClick={handleShare}
              className="flex items-center gap-1.5 rounded-md border border-[#313244] px-2 py-1.5 text-xs text-[#a6adc8] transition-colors hover:border-[#45475a] hover:text-[#cdd6f4] sm:px-2.5"
              title="Copy share link"
            >
              {copied ? (
                <Check className="h-3 w-3 text-[#a6e3a1]" />
              ) : (
                <Share2 className="h-3 w-3" />
              )}
              <span className="hidden sm:inline">
                {copied ? "Copied!" : "Share"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* ── Main Content ──
          • <lg: a single panel is visible at a time, switched by the
            bottom tab bar. Each panel takes the full width.
          • lg+ : original 3-column layout (instructions / editor /
            output) with the optional collapsed-instructions sliver.
          The visibility is driven by `mobileView`; on lg+ we override
          everything to `flex` so all panels show again. */}
      <div className="flex flex-1 flex-col overflow-hidden lg:flex-row">
        {/* ── Instructions Panel (for tasks) ── */}
        {hasTasks && activeTask && showInstructions && (
          <div
            className={`${
              mobileView === "instructions" ? "flex" : "hidden"
            } w-full flex-1 flex-col border-b border-[#313244] bg-[#181825] lg:flex lg:w-72 lg:flex-none lg:shrink-0 lg:border-b-0 lg:border-r`}
          >
            <div className="flex items-center justify-between border-b border-[#313244] px-3 py-2">
              <span className="truncate text-xs font-medium text-[#89b4fa]">
                Task {activeTaskIndex + 1}: {activeTask.title}
              </span>
              {/* The collapse-X is desktop-only; on mobile the tab bar
                  is how you leave this view. */}
              <button
                onClick={() => setShowInstructions(false)}
                className="hidden rounded p-0.5 text-[#585b70] hover:text-[#cdd6f4] lg:block"
                title="Collapse instructions"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-auto p-4 text-sm leading-relaxed text-[#cdd6f4]">
              <p className="whitespace-pre-wrap">{activeTask.instructions}</p>

              {activeTask.hints.length > 0 && (
                <div className="mt-6">
                  <button
                    onClick={() =>
                      setHintsRevealed(
                        Math.min(hintsRevealed + 1, activeTask.hints.length)
                      )
                    }
                    disabled={hintsRevealed >= activeTask.hints.length}
                    className="flex items-center gap-1.5 text-xs text-[#f9e2af] hover:underline disabled:opacity-40"
                  >
                    <Lightbulb className="h-3.5 w-3.5" />
                    {hintsRevealed >= activeTask.hints.length
                      ? "All hints revealed"
                      : `Show hint (${hintsRevealed}/${activeTask.hints.length})`}
                  </button>
                  {hintsRevealed > 0 && (
                    <div className="mt-2 space-y-2">
                      {activeTask.hints.slice(0, hintsRevealed).map((h, i) => (
                        <div
                          key={i}
                          className="rounded-lg bg-[#f9e2af]/10 px-3 py-2 text-xs text-[#f9e2af]"
                        >
                          <span className="font-semibold">
                            Hint {i + 1}:
                          </span>{" "}
                          {h}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {isCurrentTaskComplete && (
              <div className="border-t border-[#313244] px-3 py-3">
                <div className="flex items-center gap-2 rounded-lg bg-[#a6e3a1]/10 px-3 py-2 text-xs text-[#a6e3a1]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  Task completed!
                </div>
              </div>
            )}
          </div>
        )}

        {/* Collapsed-instructions affordance — desktop only. On mobile
            the bottom tab bar provides the "go to instructions" entry. */}
        {hasTasks && !showInstructions && (
          <button
            onClick={() => setShowInstructions(true)}
            className="hidden w-8 shrink-0 items-center justify-center border-r border-[#313244] bg-[#181825] text-[#585b70] hover:text-[#cdd6f4] lg:flex"
            title="Show instructions"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        )}

        {/* ── Editor panel ── */}
        <div
          className={`${
            mobileView === "editor" ? "flex" : "hidden"
          } w-full flex-1 flex-col lg:flex lg:border-r lg:border-[#313244]`}
        >
          <div className="flex h-8 items-center border-b border-[#313244] bg-[#181825] px-3">
            <span className="text-xs text-[#6c7086]">
              {env.language === "python"
                ? "main.py"
                : env.language === "javascript"
                  ? "index.js"
                  : "query.sql"}
            </span>
            <span className="ml-auto hidden text-[10px] text-[#585b70] sm:inline">
              Shift+Enter to run
            </span>
          </div>
          <div className="flex-1 overflow-hidden">
            {envReady && (
              <CodeEditor
                key={activeTask?.id || "default"}
                initialCode={code}
                language={env.language}
                onChange={handleCodeChange}
                onRun={handleRun}
              />
            )}
          </div>
        </div>

        {/* ── Output panel ── */}
        <div
          className={`${
            mobileView === "output" ? "flex" : "hidden"
          } w-full flex-1 flex-col lg:flex`}
        >
          <div className="flex h-8 items-center border-b border-[#313244] bg-[#181825] px-3">
            <span className="text-xs text-[#6c7086]">Output</span>
            {activeRuntime === "cloud" && (
              <span className="ml-2 inline-flex items-center gap-1 rounded bg-[#cba6f7]/10 px-1.5 py-0.5 text-[10px] text-[#cba6f7]">
                <Cloud className="h-3 w-3" />
                cloud
              </span>
            )}
            {isCloudRunning && cloudStatusMessage && (
              <span className="ml-2 flex min-w-0 items-center gap-1 truncate text-[10px] text-[#cba6f7]">
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                <span className="truncate">{cloudStatusMessage}</span>
              </span>
            )}
            {isBrowserRunning && (
              <span className="ml-2 flex items-center gap-1 text-[10px] text-[#89b4fa]">
                <Loader2 className="h-3 w-3 animate-spin" />
                executing...
              </span>
            )}
          </div>
          <div className="flex flex-1 flex-col overflow-hidden">
            {cloudAlert && (
              <CloudRequiredBanner
                alert={cloudAlert}
                onDismiss={() => setCloudAlert(null)}
                onRunCloud={() => handleRunCloud()}
                cloudRunning={isCloudRunning}
              />
            )}
            <div className="flex-1 overflow-hidden">
              <OutputPanel outputs={outputs} isRunning={isRunning} />
            </div>
          </div>
        </div>
      </div>

      {/* ── Mobile tab bar ──
          Only renders <lg. Three tabs (or two when there are no tasks)
          for switching between the panels we just made mutually
          exclusive on small screens. */}
      <nav className="flex shrink-0 border-t border-[#313244] bg-[#181825] lg:hidden">
        {hasTasks && (
          <MobileTabButton
            label="Task"
            active={mobileView === "instructions"}
            onClick={() => setMobileView("instructions")}
            icon={<BookOpen className="h-4 w-4" />}
            badge={
              isCurrentTaskComplete ? (
                <CheckCircle2 className="h-3 w-3 text-[#a6e3a1]" />
              ) : null
            }
          />
        )}
        <MobileTabButton
          label="Code"
          active={mobileView === "editor"}
          onClick={() => setMobileView("editor")}
          icon={<Code2 className="h-4 w-4" />}
        />
        <MobileTabButton
          label="Output"
          active={mobileView === "output"}
          onClick={() => setMobileView("output")}
          icon={<Terminal className="h-4 w-4" />}
          badge={
            isRunning ? (
              <Loader2 className="h-3 w-3 animate-spin text-[#89b4fa]" />
            ) : outputs.some((o) => o.type === "error") ? (
              <span className="h-1.5 w-1.5 rounded-full bg-[#f38ba8]" />
            ) : null
          }
        />
      </nav>
    </>
  );
}

// ═══════════════════════════════════════════
// Mobile tab button (bottom nav, <lg only)
// ═══════════════════════════════════════════

function MobileTabButton({
  label,
  active,
  onClick,
  icon,
  badge,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[11px] transition-colors ${
        active
          ? "bg-[#1e1e2e] text-[#89b4fa]"
          : "text-[#6c7086] hover:bg-[#1e1e2e]/40 hover:text-[#cdd6f4]"
      }`}
    >
      <span className="relative">
        {icon}
        {badge && (
          <span className="absolute -top-1 -right-2 flex h-3 min-w-3 items-center justify-center">
            {badge}
          </span>
        )}
      </span>
      <span className="font-medium">{label}</span>
    </button>
  );
}

// ═══════════════════════════════════════════
// Execution Mode Badge
// ═══════════════════════════════════════════

function ExecutionBadge({ mode }: { mode: Environment["executionMode"] }) {
  if (mode === "cloud") {
    return (
      <span className="hidden items-center gap-1 rounded-md border border-[#cba6f7]/30 bg-[#cba6f7]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#cba6f7] sm:inline-flex">
        <Cloud className="h-3 w-3" />
        Cloud
      </span>
    );
  }
  if (mode === "browser") {
    return (
      <span className="hidden items-center gap-1 rounded-md border border-[#89b4fa]/30 bg-[#89b4fa]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#89b4fa] sm:inline-flex">
        <Cpu className="h-3 w-3" />
        Browser
      </span>
    );
  }
  return (
    <span className="hidden items-center gap-1 rounded-md border border-[#f9e2af]/30 bg-[#f9e2af]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#f9e2af] sm:inline-flex">
      <Zap className="h-3 w-3" />
      Auto
    </span>
  );
}

// ═══════════════════════════════════════════
// Cloud Required Banner (shown when code needs cloud)
// ═══════════════════════════════════════════

function CloudRequiredBanner({
  alert,
  onDismiss,
  onRunCloud,
  cloudRunning = false,
}: {
  alert: {
    source: "static" | "runtime" | "forced";
    title: string;
    detail: string;
    blockedModules: string[];
  };
  onDismiss: () => void;
  onRunCloud?: () => void;
  cloudRunning?: boolean;
}) {
  // `static` is now an informational notice (code still runs), so use yellow;
  // `runtime` and `forced` are harder blockers, so use purple.
  const isNotice = alert.source === "static";
  const accentBorder = isNotice ? "border-[#f9e2af]/30" : "border-[#cba6f7]/30";
  const accentBg = isNotice
    ? "from-[#f9e2af]/10 to-[#fab387]/5"
    : "from-[#cba6f7]/10 to-[#89b4fa]/5";
  const iconBg = isNotice ? "bg-[#f9e2af]/20" : "bg-[#cba6f7]/20";
  const iconColor = isNotice ? "text-[#f9e2af]" : "text-[#cba6f7]";

  // Detect GUI-only blockers — cloud can't run these either (headless VM, no $DISPLAY).
  const guiBlockers = alert.blockedModules.filter((m) =>
    CLOUD_ALSO_BLOCKED.has(m),
  );
  const allGui =
    guiBlockers.length > 0 && guiBlockers.length === alert.blockedModules.length;
  const someGui = guiBlockers.length > 0 && !allGui;
  // Only offer "Run in Cloud" if at least one blocked module can benefit from it.
  const cloudCouldHelp = !allGui;

  return (
    <div
      className={`border-b ${accentBorder} bg-gradient-to-br ${accentBg} px-4 py-3`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${iconBg}`}
        >
          {alert.source === "runtime" ? (
            <AlertTriangle className={`h-4 w-4 ${iconColor}`} />
          ) : isNotice ? (
            <AlertTriangle className={`h-4 w-4 ${iconColor}`} />
          ) : (
            <Cloud className={`h-4 w-4 ${iconColor}`} />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-[#cdd6f4]">
              {alert.title}
            </h4>
            <button
              onClick={onDismiss}
              className="rounded p-0.5 text-[#585b70] hover:bg-[#313244] hover:text-[#cdd6f4]"
              aria-label="Dismiss"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[#a6adc8]">
            {alert.detail}
          </p>

          {alert.blockedModules.length > 0 && (
            <div className="mt-2 space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#6c7086]">
                Blocked by
              </p>
              <div className="flex flex-wrap gap-1.5">
                {alert.blockedModules.map((m) => (
                  <span
                    key={m}
                    className="inline-flex items-center gap-1 rounded-md bg-[#313244] px-2 py-0.5 text-[11px]"
                    title={explainBlockedModule(m)}
                  >
                    <code className="font-mono text-[#f38ba8]">{m}</code>
                    <span className="text-[#6c7086]">
                      — {explainBlockedModule(m)}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="mt-3 flex items-center gap-2">
            {cloudCouldHelp && onRunCloud ? (
              <button
                onClick={onRunCloud}
                disabled={cloudRunning}
                className="flex items-center gap-1.5 rounded-md bg-[#cba6f7] px-3 py-1.5 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#b4befe] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {cloudRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Cloud className="h-3 w-3" />
                )}
                {cloudRunning ? "Running in cloud..." : "Run in Cloud"}
              </button>
            ) : cloudCouldHelp ? (
              <button
                disabled
                className="flex cursor-not-allowed items-center gap-1.5 rounded-md bg-[#cba6f7]/20 px-3 py-1.5 text-xs font-semibold text-[#cba6f7] opacity-70"
              >
                <Cloud className="h-3 w-3" />
                Run in Cloud
              </button>
            ) : null}
            <span className="text-[10px] text-[#6c7086]">
              {allGui
                ? "Cloud can't help — our sandbox is headless. Run locally for GUI code."
                : someGui
                ? "Cloud will run the rest; GUI code still needs a local machine."
                : "Uses a few seconds of your cloud budget."}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
