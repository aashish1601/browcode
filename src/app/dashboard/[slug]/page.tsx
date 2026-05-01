"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import Header from "@/components/Header";
import { useAuth } from "@/lib/auth";
import {
  getEnvironment,
  getPresence,
  getEnvironmentSessions,
  subscribePresence,
} from "@/lib/store";
import type { Environment, StudentPresence, Session, Task } from "@/lib/types";
import {
  Loader2,
  Users,
  Monitor,
  Smartphone,
  AlertCircle,
  CheckCircle2,
  Circle,
  Wifi,
  WifiOff,
  ArrowLeft,
  ExternalLink,
  Copy,
  Check,
  RefreshCw,
} from "lucide-react";

export default function TeacherDashboard() {
  const params = useParams();
  const slug = params.slug as string;
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [env, setEnv] = useState<Environment | null>(null);
  const [presence, setPresence] = useState<StudentPresence[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(Date.now());

  useEffect(() => {
    if (!authLoading && !user) router.push("/login");
  }, [user, authLoading, router]);

  const refresh = useCallback(async () => {
    if (!env) return;
    const [p, s] = await Promise.all([
      getPresence(env.id),
      getEnvironmentSessions(env.id),
    ]);
    setPresence(p);
    setSessions(s);
    setLastRefresh(Date.now());
  }, [env]);

  // Load environment
  useEffect(() => {
    (async () => {
      const found = await getEnvironment(slug);
      if (!found) {
        setLoading(false);
        return;
      }
      setEnv(found);

      const [p, s] = await Promise.all([
        getPresence(found.id),
        getEnvironmentSessions(found.id),
      ]);
      setPresence(p);
      setSessions(s);
      setLoading(false);
    })();
  }, [slug]);

  // Subscribe to real-time updates
  useEffect(() => {
    if (!env) return;
    const unsubscribe = subscribePresence(env.id, () => {
      void refresh();
    });
    return unsubscribe;
  }, [env, refresh]);

  // Refresh online status every 30s
  useEffect(() => {
    if (!env) return;
    const interval = setInterval(() => {
      void refresh();
    }, 30_000);
    return () => clearInterval(interval);
  }, [env, refresh]);

  const copyLink = () => {
    if (!env) return;
    navigator.clipboard.writeText(
      `${window.location.origin}/env/${env.slug}`
    );
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (authLoading || loading) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
        </main>
      </>
    );
  }

  if (!env) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <h1 className="mb-2 text-4xl font-bold text-[#f38ba8]">404</h1>
            <p className="text-[#6c7086]">Environment not found.</p>
          </div>
        </main>
      </>
    );
  }

  const hasTasks = env.tasks.length > 0;
  const onlineStudents = presence.filter((p) => p.isOnline);
  const offlineStudents = presence.filter((p) => !p.isOnline);
  const errorStudents = presence.filter((p) => p.hasError && p.isOnline);

  const getTaskProgress = (session: Session): number => {
    if (!hasTasks) return 0;
    return (session.completedTaskIds?.length || 0);
  };

  const getStudentSession = (userId: string) =>
    sessions.find((s) => s.userId === userId);

  return (
    <>
      <Header />
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8">
        {/* ── Header ── */}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <Link
              href="/"
              className="mb-2 flex items-center gap-1 text-xs text-[#6c7086] hover:text-[#cdd6f4]"
            >
              <ArrowLeft className="h-3 w-3" />
              Back to Dashboard
            </Link>
            <h1 className="text-2xl font-bold text-[#cdd6f4]">{env.name}</h1>
            <p className="mt-1 text-sm text-[#6c7086]">
              Live Student Dashboard
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={copyLink}
              className="flex items-center gap-1.5 rounded-lg border border-[#313244] px-3 py-2 text-xs text-[#a6adc8] transition-colors hover:border-[#45475a] hover:text-[#cdd6f4]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#a6e3a1]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied!" : "Copy Student Link"}
            </button>
            <Link
              href={`/env/${env.slug}`}
              className="flex items-center gap-1.5 rounded-lg bg-[#89b4fa] px-3 py-2 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open Environment
            </Link>
            <button
              onClick={() => void refresh()}
              className="rounded-lg border border-[#313244] p-2 text-[#6c7086] transition-colors hover:border-[#45475a] hover:text-[#cdd6f4]"
              title="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* ── Stats Cards ── */}
        <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            icon={<Users className="h-5 w-5" />}
            label="Total Students"
            value={presence.length}
            color="#89b4fa"
          />
          <StatCard
            icon={<Wifi className="h-5 w-5" />}
            label="Active Now"
            value={onlineStudents.length}
            color="#a6e3a1"
          />
          <StatCard
            icon={<AlertCircle className="h-5 w-5" />}
            label="With Errors"
            value={errorStudents.length}
            color="#f38ba8"
          />
          <StatCard
            icon={<CheckCircle2 className="h-5 w-5" />}
            label="All Tasks Done"
            value={
              hasTasks
                ? sessions.filter(
                    (s) =>
                      (s.completedTaskIds?.length || 0) >= env.tasks.length
                  ).length
                : 0
            }
            color="#f9e2af"
          />
        </div>

        {/* ── Task Progress Overview ── */}
        {hasTasks && (
          <div className="mb-8">
            <h2 className="mb-3 text-sm font-semibold text-[#a6adc8]">
              Task Progress Overview
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {env.tasks.map((task, i) => {
                const completedCount = sessions.filter((s) =>
                  (s.completedTaskIds || []).includes(task.id)
                ).length;
                const totalStudents = sessions.length || 1;
                const pct = Math.round((completedCount / totalStudents) * 100);
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border border-[#313244] bg-[#1e1e2e] p-4"
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#89b4fa] text-xs font-bold text-[#1e1e2e]">
                        {i + 1}
                      </span>
                      <span className="text-sm font-medium text-[#cdd6f4]">
                        {task.title}
                      </span>
                    </div>
                    <div className="mb-1 h-2 overflow-hidden rounded-full bg-[#313244]">
                      <div
                        className="h-full rounded-full bg-[#a6e3a1] transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <p className="text-xs text-[#6c7086]">
                      {completedCount}/{sessions.length} students ({pct}%)
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Student List ── */}
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#a6adc8]">
              Students ({presence.length})
            </h2>
            <span className="text-xs text-[#585b70]">
              Last refreshed {Math.round((Date.now() - lastRefresh) / 1000)}s
              ago
            </span>
          </div>

          {presence.length === 0 ? (
            <div className="flex flex-col items-center rounded-xl border border-dashed border-[#313244] py-16">
              <Users className="mb-3 h-8 w-8 text-[#585b70]" />
              <p className="mb-1 text-sm text-[#6c7086]">
                No students have connected yet
              </p>
              <p className="text-xs text-[#585b70]">
                Share the environment link to get started.
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#313244]">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-[#313244] bg-[#181825]">
                    <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                      Status
                    </th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                      Student
                    </th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                      Device
                    </th>
                    {hasTasks && (
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                        Current Task
                      </th>
                    )}
                    {hasTasks && (
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                        Progress
                      </th>
                    )}
                    <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                      Errors
                    </th>
                    <th className="px-4 py-2.5 text-left text-xs font-medium text-[#6c7086]">
                      Last Active
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {[...onlineStudents, ...offlineStudents].map((student) => {
                    const session = getStudentSession(student.userId);
                    const progress = session
                      ? getTaskProgress(session)
                      : 0;
                    const deviceIcon =
                      student.deviceInfo.screenWidth < 768 ? (
                        <Smartphone className="h-3.5 w-3.5" />
                      ) : (
                        <Monitor className="h-3.5 w-3.5" />
                      );

                    return (
                      <tr
                        key={student.id}
                        className="border-b border-[#313244]/50 last:border-0 hover:bg-[#1e1e2e]/50"
                      >
                        {/* Status */}
                        <td className="px-4 py-3">
                          {student.isOnline ? (
                            <span className="flex items-center gap-1.5 text-xs text-[#a6e3a1]">
                              <Wifi className="h-3.5 w-3.5" />
                              Online
                            </span>
                          ) : (
                            <span className="flex items-center gap-1.5 text-xs text-[#585b70]">
                              <WifiOff className="h-3.5 w-3.5" />
                              Offline
                            </span>
                          )}
                        </td>

                        {/* Student ID */}
                        <td className="px-4 py-3">
                          <span className="text-xs font-mono text-[#cdd6f4]">
                            {student.userId.replace("anon_", "").slice(0, 8)}
                          </span>
                        </td>

                        {/* Device */}
                        <td className="px-4 py-3">
                          <span className="flex items-center gap-1.5 text-xs text-[#a6adc8]">
                            {deviceIcon}
                            {student.deviceInfo.os} / {student.deviceInfo.browser}
                          </span>
                        </td>

                        {/* Current Task */}
                        {hasTasks && (
                          <td className="px-4 py-3">
                            <span className="text-xs text-[#cdd6f4]">
                              {student.currentTaskTitle || "—"}
                            </span>
                          </td>
                        )}

                        {/* Progress */}
                        {hasTasks && (
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[#313244]">
                                <div
                                  className="h-full rounded-full bg-[#a6e3a1] transition-all"
                                  style={{
                                    width: `${(progress / env.tasks.length) * 100}%`,
                                  }}
                                />
                              </div>
                              <span className="text-xs text-[#6c7086]">
                                {progress}/{env.tasks.length}
                              </span>
                            </div>
                          </td>
                        )}

                        {/* Errors */}
                        <td className="px-4 py-3">
                          {student.hasError ? (
                            <span
                              className="flex items-center gap-1.5 text-xs text-[#f38ba8]"
                              title={student.errorMessage}
                            >
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              <span className="max-w-[120px] truncate">
                                {student.errorMessage || "Error"}
                              </span>
                            </span>
                          ) : (
                            <span className="flex items-center gap-1.5 text-xs text-[#a6e3a1]">
                              <Circle className="h-3 w-3" />
                              None
                            </span>
                          )}
                        </td>

                        {/* Last Active */}
                        <td className="px-4 py-3">
                          <span className="text-xs text-[#6c7086]">
                            {formatTimeAgo(student.lastHeartbeat)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </>
  );
}

// ═══════════════════════════════════════════
// Stat Card
// ═══════════════════════════════════════════

function StatCard({
  icon,
  label,
  value,
  color,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  color: string;
}) {
  return (
    <div className="rounded-xl border border-[#313244] bg-[#1e1e2e] p-5">
      <div className="mb-2 flex items-center gap-2" style={{ color }}>
        {icon}
        <span className="text-xs font-medium text-[#6c7086]">{label}</span>
      </div>
      <p className="text-3xl font-bold text-[#cdd6f4]">{value}</p>
    </div>
  );
}

// ═══════════════════════════════════════════
// Time formatting
// ═══════════════════════════════════════════

function formatTimeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const secs = Math.floor(diff / 1000);
  if (secs < 10) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
