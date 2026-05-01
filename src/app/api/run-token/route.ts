/**
 * POST /api/run-token
 * ─────────────────────────────────────────────────────────────────────
 * Issues a short-lived HMAC-signed capability token that authorises a
 * single browser to call `/api/run-cloud` for a specific environment.
 *
 * Why this exists:
 *   `/api/run-cloud` spins up paid E2B microVMs. Without a gate any
 *   bot that finds the URL can drain the team's E2B budget. This
 *   endpoint is the gate. It's cheap (no third-party calls) and rate-
 *   limited so a brute-force-the-gate attack also fails.
 *
 * Auth model:
 *   - Logged-in teachers/students send their Supabase access token in
 *     `Authorization: Bearer <jwt>`. We verify it server-side and bind
 *     the run-token to their auth user id. Strong identity.
 *   - Anonymous students send their localStorage anon id in the body.
 *     We don't (and can't) verify it — but the run-token still binds
 *     to (envId, anonId) so it's worthless for any other env, and the
 *     5-minute expiry plus per-key rate limit make scripted abuse
 *     uneconomical.
 *
 * Request:
 *   { envSlug: string, anonId?: string }
 *
 * Response (200):
 *   { ok: true, token, exp, ttlSeconds }
 *
 * Response (4xx):
 *   { ok: false, error }
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  signRunToken,
  sanitizeUserId,
  TOKEN_TTL_SECONDS,
} from "@/lib/runToken";
import {
  tokenIssueLimiter,
  getClientIp,
} from "@/lib/rateLimit";

export const runtime = "nodejs";
// Token issuance is a tiny request — keep the budget modest so we fail
// fast if Supabase auth is slow.
export const maxDuration = 10;

interface TokenRequest {
  envSlug?: string;
  anonId?: string;
}

function getServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  // Service role lets us bypass RLS to look up the env's id from its
  // slug regardless of who's calling. Falls back to publishable key
  // if not configured (tokens still work, just slightly slower).
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Resolve the requesting user — Supabase JWT first, anon id fallback. */
async function resolveCallerUserId(req: NextRequest, anonIdRaw?: string) {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";

  if (bearer) {
    const supabase = getServerClient();
    if (supabase) {
      const { data, error } = await supabase.auth.getUser(bearer);
      if (!error && data?.user?.id) {
        return { kind: "auth" as const, userId: data.user.id };
      }
      // Bearer present but invalid — refuse rather than silently fall back.
      return { kind: "invalid" as const, userId: null };
    }
  }

  const anon = sanitizeUserId(anonIdRaw);
  if (!anon) return { kind: "missing" as const, userId: null };
  return { kind: "anon" as const, userId: anon };
}

export async function POST(req: NextRequest) {
  // ── Body ──
  let body: TokenRequest = {};
  try {
    body = (await req.json()) as TokenRequest;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const envSlug = typeof body.envSlug === "string" ? body.envSlug.trim() : "";
  if (!envSlug || envSlug.length > 200 || !/^[a-z0-9-]+$/i.test(envSlug)) {
    return NextResponse.json(
      { ok: false, error: "Missing or invalid envSlug" },
      { status: 400 },
    );
  }

  // ── Caller identity ──
  const caller = await resolveCallerUserId(req, body.anonId);
  if (caller.kind === "invalid") {
    return NextResponse.json(
      { ok: false, error: "Invalid Supabase access token" },
      { status: 401 },
    );
  }
  if (caller.kind === "missing" || !caller.userId) {
    return NextResponse.json(
      { ok: false, error: "Missing identity (sign in or send a valid anon id)" },
      { status: 400 },
    );
  }

  // ── Rate-limit per (userId, ip) ──
  const ip = getClientIp(req);
  const userKey = `u:${caller.userId}`;
  const ipKey = `ip:${ip}`;
  for (const k of [userKey, ipKey]) {
    const lim = tokenIssueLimiter.consume(k);
    if (!lim.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: `Too many token requests. Try again in ${Math.ceil(lim.retryAfterMs / 1000)}s.`,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(lim.retryAfterMs / 1000)),
            "X-RateLimit-Reset": String(Math.ceil(lim.resetAt / 1000)),
          },
        },
      );
    }
  }

  // ── Resolve env slug → id ──
  const supabase = getServerClient();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Server is missing Supabase configuration." },
      { status: 500 },
    );
  }

  const { data: env, error: envErr } = await supabase
    .from("environments")
    .select("id, is_public, owner_id")
    .eq("slug", envSlug)
    .maybeSingle();

  if (envErr) {
    return NextResponse.json(
      { ok: false, error: `Env lookup failed: ${envErr.message}` },
      { status: 500 },
    );
  }
  if (!env) {
    return NextResponse.json(
      { ok: false, error: "Environment not found" },
      { status: 404 },
    );
  }
  // If the env is private, only its owner gets a token.
  if (env.is_public === false) {
    if (caller.kind !== "auth" || caller.userId !== env.owner_id) {
      return NextResponse.json(
        { ok: false, error: "This environment is private" },
        { status: 403 },
      );
    }
  }

  // ── Sign ──
  const signed = signRunToken({
    envId: env.id,
    userId: caller.userId,
  });
  if (!signed) {
    // STKIO_RUN_SECRET missing or too short — fail closed.
    return NextResponse.json(
      {
        ok: false,
        error:
          "Cloud execution is disabled: STKIO_RUN_SECRET is not set on the server. Generate one with `node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"` and restart.",
      },
      { status: 503 },
    );
  }

  return NextResponse.json({
    ok: true,
    token: signed.token,
    exp: signed.exp,
    ttlSeconds: TOKEN_TTL_SECONDS,
    envId: env.id,
  });
}
