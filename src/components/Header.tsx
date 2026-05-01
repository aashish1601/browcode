"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { LogIn, LogOut, Loader2 } from "lucide-react";

export default function Header() {
  const pathname = usePathname();
  const { user, loading, signOut } = useAuth();

  const isEnvPage = pathname.startsWith("/env/");

  return (
    <header className="border-b border-[#313244] bg-[#1e1e2e]">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#89b4fa] font-bold text-[#1e1e2e] text-sm">
            S
          </div>
          <span className="text-lg font-bold text-[#cdd6f4]">
            stk<span className="text-[#89b4fa]">.io</span>
          </span>
        </Link>

        <div className="flex items-center gap-1">
          {/* Only show admin nav links if logged in */}
          {user && !isEnvPage && (
            <>
              <Link
                href="/"
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  pathname === "/"
                    ? "bg-[#313244] text-[#cdd6f4]"
                    : "text-[#6c7086] hover:text-[#cdd6f4]"
                }`}
              >
                Dashboard
              </Link>
              <Link
                href="/create"
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  pathname === "/create"
                    ? "bg-[#313244] text-[#cdd6f4]"
                    : "text-[#6c7086] hover:text-[#cdd6f4]"
                }`}
              >
                Create
              </Link>
            </>
          )}

          {/* Auth buttons */}
          {loading ? (
            <Loader2 className="ml-2 h-4 w-4 animate-spin text-[#6c7086]" />
          ) : user ? (
            <div className="ml-2 flex items-center gap-2">
              <span className="hidden text-xs text-[#6c7086] sm:inline">
                {user.user_metadata?.display_name || user.email}
              </span>
              <button
                onClick={() => signOut()}
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-[#6c7086] transition-colors hover:bg-[#313244] hover:text-[#cdd6f4]"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Log out</span>
              </button>
            </div>
          ) : !isEnvPage ? (
            <Link
              href="/login"
              className="ml-2 flex items-center gap-1.5 rounded-md bg-[#89b4fa] px-3 py-1.5 text-xs font-semibold text-[#1e1e2e] transition-colors hover:bg-[#74c7ec]"
            >
              <LogIn className="h-3.5 w-3.5" />
              Teacher Login
            </Link>
          ) : null}
        </div>
      </div>
    </header>
  );
}
