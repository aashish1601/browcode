"use client";

import { useCallback, useRef, useState } from "react";
import type { PyodideOutput } from "./usePyodide";
import type { EnvironmentFile } from "./types";
import { supabase } from "./supabase";
import { getAnonSessionId } from "./auth";

export interface UseCloudRunReturn {
  /** idle → running → (ready | error). Mirrors usePyodide's shape. */
  status: "idle" | "running" | "ready" | "error";
  /** Latest status message from the server (e.g. "Spinning up sandbox…"). */
  statusMessage: string;
  /** Live-streamed outputs from the cloud sandbox. */
  outputs: PyodideOutput[];
  /** Kick off a cloud run. Resolves when the stream finishes. */
  runCloud: (
    code: string,
    packages?: string[],
    files?: EnvironmentFile[],
  ) => Promise<void>;
  /** Abort the in-flight run. */
  interrupt: () => void;
  /** Wipe the output log. */
  clearOutputs: () => void;
}

/**
 * Client hook that talks to `/api/run-cloud`, which streams Server-Sent Events
 * from an E2B microVM back to the browser. Events map directly onto the
 * `PyodideOutput` shape so the same `<OutputPanel>` component can render them.
 *
 * Auth flow (read this — it matters):
 *   1. We mint a short-lived run-token via `/api/run-token`. The token is
 *      bound to (envId, userId, expiry) and signed by the server.
 *   2. We send that token in `Authorization: Bearer <token>` to
 *      `/api/run-cloud`.
 *   3. Tokens are cached in this hook until ~30s before they expire, then
 *      automatically refreshed on the next run.
 *   4. If the server rejects with 401 we drop the cached token and retry
 *      ONCE with a fresh one (handles the "page sat idle for 6 minutes"
 *      case gracefully).
 */
export function useCloudRun(
  environmentId?: string,
  envSlug?: string,
): UseCloudRunReturn {
  const [status, setStatus] = useState<UseCloudRunReturn["status"]>("idle");
  const [statusMessage, setStatusMessage] = useState("");
  const [outputs, setOutputs] = useState<PyodideOutput[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  // Cached run-token. We refresh when there's <30s left.
  const tokenRef = useRef<{ token: string; exp: number } | null>(null);

  const clearOutputs = useCallback(() => {
    setOutputs([]);
  }, []);

  const interrupt = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStatus("ready");
    setStatusMessage("");
  }, []);

  /** Fetch (or reuse) a run-token. Returns null on failure. */
  const ensureRunToken = useCallback(async (): Promise<string | null> => {
    if (!envSlug) return null;
    const now = Math.floor(Date.now() / 1000);
    if (tokenRef.current && tokenRef.current.exp - now > 30) {
      return tokenRef.current.token;
    }
    // Get the user's Supabase session if logged in (teachers); fall back
    // to anonymous id (students).
    let supabaseAccessToken: string | null = null;
    let anonId: string | null = null;
    if (supabase) {
      try {
        const { data } = await supabase.auth.getSession();
        supabaseAccessToken = data.session?.access_token ?? null;
      } catch {
        // ignore
      }
    }
    if (!supabaseAccessToken) {
      anonId = getAnonSessionId();
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (supabaseAccessToken) {
      headers["Authorization"] = `Bearer ${supabaseAccessToken}`;
    }
    let res: Response;
    try {
      res = await fetch("/api/run-token", {
        method: "POST",
        headers,
        body: JSON.stringify({ envSlug, anonId }),
      });
    } catch (err) {
      setOutputs((prev) => [
        ...prev,
        {
          type: "error",
          text: `Couldn't reach token endpoint: ${(err as Error).message}`,
        },
      ]);
      return null;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as { error?: string });
      setOutputs((prev) => [
        ...prev,
        {
          type: "error",
          text: `Cloud auth failed (${res.status}): ${body?.error || res.statusText}`,
        },
      ]);
      return null;
    }
    const data = (await res.json()) as { token: string; exp: number };
    tokenRef.current = { token: data.token, exp: data.exp };
    return data.token;
  }, [envSlug]);

  const runCloud = useCallback(
    async (code: string, packages: string[] = [], files: EnvironmentFile[] = []) => {
      // Cancel any previous run
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setOutputs([]);
      setStatusMessage("Authorising cloud run...");
      setStatus("running");

      const attemptRun = async (token: string): Promise<Response> =>
        fetch("/api/run-cloud", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            code,
            language: "python",
            packages,
            files: files.map((f) => ({ name: f.name, content: f.content })),
            environmentId,
          }),
          signal: ctrl.signal,
        });

      let token = await ensureRunToken();
      if (!token) {
        setStatus("error");
        setStatusMessage("");
        return;
      }

      setStatusMessage("Connecting to cloud...");

      let response: Response;
      try {
        response = await attemptRun(token);
        // Auto-retry once with a fresh token if the server says expired.
        if (response.status === 401) {
          tokenRef.current = null;
          token = await ensureRunToken();
          if (!token) {
            setStatus("error");
            setStatusMessage("");
            return;
          }
          response = await attemptRun(token);
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          setStatus("ready");
          return;
        }
        setOutputs([
          { type: "error", text: `Cloud run failed to start: ${(err as Error).message}` },
        ]);
        setStatus("error");
        setStatusMessage("");
        return;
      }

      if (!response.ok || !response.body) {
        // Try to surface the JSON {error} field for nicer messages.
        let detail = "";
        try {
          const j = await response.clone().json();
          detail = (j && typeof j === "object" && "error" in j ? String(j.error) : "") || "";
        } catch {
          detail = (await response.text().catch(() => "")) || "";
        }
        setOutputs([
          {
            type: "error",
            text: `Cloud run HTTP ${response.status}: ${detail || "no body"}`,
          },
        ]);
        setStatus("error");
        setStatusMessage("");
        return;
      }

      // ── Parse the SSE stream ──
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          // SSE events are separated by blank lines
          let sepIndex = buffer.indexOf("\n\n");
          while (sepIndex !== -1) {
            const rawEvent = buffer.slice(0, sepIndex);
            buffer = buffer.slice(sepIndex + 2);
            dispatchEvent(rawEvent);
            sepIndex = buffer.indexOf("\n\n");
          }
        }
        // Any tail data in buffer — try to parse
        if (buffer.trim()) dispatchEvent(buffer);
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          setStatus("ready");
          setStatusMessage("");
          return;
        }
        setOutputs((prev) => [
          ...prev,
          { type: "error", text: `Stream error: ${(err as Error).message}` },
        ]);
        setStatus("error");
      }

      setStatus((s) => (s === "error" ? "error" : "ready"));
      setStatusMessage("");
      abortRef.current = null;

      function dispatchEvent(raw: string) {
        // Parse "data: {...}" lines (ignore any other fields)
        const lines = raw.split("\n");
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const payload = line.slice(6).trim();
          if (!payload) continue;
          try {
            const evt = JSON.parse(payload);
            applyEvent(evt);
          } catch {
            // ignore malformed JSON
          }
        }
      }

      function applyEvent(evt: {
        type: string;
        text?: string;
        imageData?: string;
        traceback?: string;
        elapsedSec?: number;
      }) {
        switch (evt.type) {
          case "status":
            setStatusMessage(evt.text || "");
            break;
          case "stdout":
            setOutputs((prev) => [...prev, { type: "stdout", text: evt.text || "" }]);
            break;
          case "stderr":
            setOutputs((prev) => [...prev, { type: "stderr", text: evt.text || "" }]);
            break;
          case "result":
            if (evt.text) {
              setOutputs((prev) => [...prev, { type: "result", text: evt.text! }]);
            }
            break;
          case "chart":
            if (evt.imageData) {
              setOutputs((prev) => [
                ...prev,
                { type: "chart", imageData: evt.imageData! },
              ]);
            }
            break;
          case "error":
            setOutputs((prev) => [
              ...prev,
              {
                type: "error",
                text: evt.text || "Unknown error",
                traceback: evt.traceback || "",
              },
            ]);
            break;
          case "done":
            setStatusMessage("");
            break;
        }
      }
    },
    [environmentId, ensureRunToken],
  );

  return { status, statusMessage, outputs, runCloud, interrupt, clearOutputs };
}
