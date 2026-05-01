"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Header from "@/components/Header";
import { useAuth } from "@/lib/auth";
import { getEnvironments, deleteEnvironment } from "@/lib/store";
import type { Environment } from "@/lib/types";
import {
  Copy,
  Trash2,
  ExternalLink,
  Plus,
  Code2,
  BarChart3,
  Database,
  Loader2,
  Pencil,
  Users,
  ListChecks,
} from "lucide-react";

const langIcons: Record<string, React.ReactNode> = {
  python: <Code2 className="h-4 w-4" />,
  javascript: <BarChart3 className="h-4 w-4" />,
  sql: <Database className="h-4 w-4" />,
};

const langColors: Record<string, string> = {
  python: "bg-[#f9e2af] text-[#1e1e2e]",
  javascript: "bg-[#fab387] text-[#1e1e2e]",
  sql: "bg-[#89b4fa] text-[#1e1e2e]",
};

export default function Dashboard() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [envs, setEnvs] = useState<Environment[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    getEnvironments().then((data) => {
      setEnvs(data);
      setLoading(false);
    });
  }, [user, authLoading, router]);

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this environment? Students will lose access.")) return;
    await deleteEnvironment(id);
    const updated = await getEnvironments();
    setEnvs(updated);
  };

  const copyLink = (slug: string) => {
    const url = `${window.location.origin}/env/${slug}`;
    navigator.clipboard.writeText(url);
    setCopied(slug);
    setTimeout(() => setCopied(null), 2000);
  };

  if (authLoading || (!user && !authLoading)) {
    return (
      <>
        <Header />
        <main className="flex flex-1 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
        </main>
      </>
    );
  }

  return (
    <>
      <Header />
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-[#cdd6f4]">
              Your Environments
            </h1>
            <p className="mt-1 text-sm text-[#6c7086]">
              Create an environment, get a link, share it with anyone.
            </p>
          </div>
          <Link
            href="/create"
            className="flex items-center gap-2 rounded-lg bg-[#89b4fa] px-4 py-2.5 text-sm font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
          >
            <Plus className="h-4 w-4" />
            New Environment
          </Link>
        </div>

        {loading ? (
          <div className="flex justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
          </div>
        ) : envs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#313244] py-20">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#1e1e2e]">
              <Code2 className="h-8 w-8 text-[#6c7086]" />
            </div>
            <h2 className="mb-2 text-lg font-semibold text-[#cdd6f4]">
              No environments yet
            </h2>
            <p className="mb-6 max-w-sm text-center text-sm text-[#6c7086]">
              Create your first environment. Pick the language, add packages,
              write starter code, and share the link with your students.
            </p>
            <Link
              href="/create"
              className="flex items-center gap-2 rounded-lg bg-[#89b4fa] px-5 py-2.5 text-sm font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
            >
              <Plus className="h-4 w-4" />
              Create Environment
            </Link>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {envs.map((env) => (
              <div
                key={env.id}
                className="group flex flex-col rounded-xl border border-[#313244] bg-[#1e1e2e] p-5 transition-colors hover:border-[#45475a]"
              >
                <div className="mb-3 flex items-start justify-between">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ${langColors[env.language] || ""}`}
                    >
                      {langIcons[env.language]}
                      {env.language}
                    </span>
                    {env.tasks.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#313244] px-2 py-0.5 text-[10px] text-[#a6adc8]">
                        <ListChecks className="h-3 w-3" />
                        {env.tasks.length} tasks
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => handleDelete(env.id)}
                    className="rounded p-1 text-[#585b70] opacity-0 transition-all hover:bg-[#313244] hover:text-[#f38ba8] group-hover:opacity-100"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                <h3 className="mb-1 text-base font-semibold text-[#cdd6f4]">
                  {env.name}
                </h3>
                <p className="mb-4 flex-1 text-sm text-[#6c7086] line-clamp-2">
                  {env.description || "No description"}
                </p>

                {env.packages.length > 0 && (
                  <div className="mb-4 flex flex-wrap gap-1">
                    {env.packages.slice(0, 4).map((pkg) => (
                      <span
                        key={pkg}
                        className="rounded bg-[#313244] px-2 py-0.5 text-xs text-[#a6adc8]"
                      >
                        {pkg}
                      </span>
                    ))}
                    {env.packages.length > 4 && (
                      <span className="rounded bg-[#313244] px-2 py-0.5 text-xs text-[#6c7086]">
                        +{env.packages.length - 4} more
                      </span>
                    )}
                  </div>
                )}

                {/* Action buttons */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[#313244] pt-3">
                  <button
                    onClick={() => copyLink(env.slug)}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#313244] px-3 py-2 text-xs font-medium text-[#cdd6f4] transition-colors hover:bg-[#45475a]"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copied === env.slug ? "Copied!" : "Copy Link"}
                  </button>
                  <Link
                    href={`/create?edit=${env.id}`}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-[#313244] px-3 py-2 text-xs font-medium text-[#cdd6f4] transition-colors hover:bg-[#45475a]"
                    title="Edit"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Link>
                  <Link
                    href={`/dashboard/${env.slug}`}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-[#313244] px-3 py-2 text-xs font-medium text-[#cdd6f4] transition-colors hover:bg-[#45475a]"
                    title="Student Dashboard"
                  >
                    <Users className="h-3.5 w-3.5" />
                  </Link>
                  <Link
                    href={`/env/${env.slug}`}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-[#89b4fa] px-3 py-2 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
                    title="Open"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </>
  );
}
