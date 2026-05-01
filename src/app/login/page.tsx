"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/auth";
import { LogIn, UserPlus, Loader2 } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const { signIn, signUp, user, loading: authLoading } = useAuth();

  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState("");

  // Redirect if already logged in
  useEffect(() => {
    if (!authLoading && user) router.push("/");
  }, [authLoading, user, router]);

  if (authLoading || user) {
    return (
      <div className="flex min-h-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#89b4fa]" />
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);

    if (mode === "signup") {
      if (!displayName.trim()) {
        setError("Please enter your name.");
        setLoading(false);
        return;
      }
      const { error: err } = await signUp(email, password, displayName.trim());
      if (err) {
        setError(err);
      } else {
        setSuccess("Account created! Check your email to confirm, then log in.");
        setMode("login");
      }
    } else {
      const { error: err } = await signIn(email, password);
      if (err) {
        setError(err);
      } else {
        router.push("/");
      }
    }

    setLoading(false);
  };

  return (
    <div className="flex min-h-full flex-col items-center justify-center px-4">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="mb-8 text-center">
          <Link href="/" className="inline-flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#89b4fa] text-lg font-bold text-[#1e1e2e]">
              S
            </div>
            <span className="text-2xl font-bold text-[#cdd6f4]">
              stk<span className="text-[#89b4fa]">.io</span>
            </span>
          </Link>
          <p className="mt-3 text-sm text-[#6c7086]">
            {mode === "login"
              ? "Sign in to manage your environments"
              : "Create a teacher account"}
          </p>
        </div>

        {/* Tab toggle */}
        <div className="mb-6 flex rounded-lg bg-[#1e1e2e] p-1">
          <button
            onClick={() => { setMode("login"); setError(""); setSuccess(""); }}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              mode === "login"
                ? "bg-[#313244] text-[#cdd6f4]"
                : "text-[#6c7086] hover:text-[#a6adc8]"
            }`}
          >
            <LogIn className="h-3.5 w-3.5" />
            Log In
          </button>
          <button
            onClick={() => { setMode("signup"); setError(""); setSuccess(""); }}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              mode === "signup"
                ? "bg-[#313244] text-[#cdd6f4]"
                : "text-[#6c7086] hover:text-[#a6adc8]"
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Sign Up
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === "signup" && (
            <div>
              <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">
                Your Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Dr. Sharma"
                required={mode === "signup"}
                className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
              />
            </div>
          )}

          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@university.edu"
              required
              className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-sm font-medium text-[#a6adc8]">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              required
              minLength={6}
              className="w-full rounded-lg border border-[#313244] bg-[#1e1e2e] px-3 py-2.5 text-sm text-[#cdd6f4] placeholder-[#585b70] outline-none transition-colors focus:border-[#89b4fa]"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-[#f38ba8]/10 px-3 py-2 text-sm text-[#f38ba8]">
              {error}
            </div>
          )}

          {success && (
            <div className="rounded-lg bg-[#a6e3a1]/10 px-3 py-2 text-sm text-[#a6e3a1]">
              {success}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#89b4fa] px-4 py-2.5 text-sm font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec] disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : mode === "login" ? (
              <LogIn className="h-4 w-4" />
            ) : (
              <UserPlus className="h-4 w-4" />
            )}
            {mode === "login" ? "Log In" : "Create Account"}
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-[#585b70]">
          Students don&apos;t need an account. Just open the link your teacher shared.
        </p>
      </div>
    </div>
  );
}
