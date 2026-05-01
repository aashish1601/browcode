/**
 * Run-token: short-lived HMAC-SHA256 capability that proves a Run request
 * was issued by an stk.io page (and is bound to a specific environment +
 * user) rather than by an attacker hammering /api/run-cloud directly.
 *
 * Threat model
 * ────────────
 * /api/run-cloud spins up an E2B microVM on every request. Each sandbox
 * costs real money. Without this gate, anyone who knew the URL could
 * POST arbitrary code and drain our E2B account. With this gate:
 *   • You must call /api/run-token first (which itself is rate-limited).
 *   • The token expires in TOKEN_TTL_SECONDS.
 *   • The token is bound to (envId, userId) so it can't be reused for
 *     a different environment to bypass per-env budget limits.
 *   • Forging a token requires the server-side STKIO_RUN_SECRET, which
 *     never leaves the server.
 *
 * Token format (compact, URL-safe):
 *   <base64url(JSON payload)>.<base64url(HMAC-SHA256(payload))>
 *
 * Payload:
 *   { e: envId, u: userId, x: expSeconds, i: issuedAtSeconds, n: nonce }
 *
 * We keep field names short so headers stay tiny. The nonce is just for
 * uniqueness — replay protection is enforced by the short TTL, not by a
 * server-side nonce store (that would require Redis to scale; the TTL
 * window is small enough to make replay attacks economically pointless).
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_TTL_SECONDS = 5 * 60; // 5 minutes

const SECRET_ENV = "STKIO_RUN_SECRET";

interface TokenPayload {
  /** environment id (UUID) the token is valid for */
  e: string;
  /** user id (Supabase user.id or anon session id) */
  u: string;
  /** Unix seconds — token is rejected after this time */
  x: number;
  /** Unix seconds when issued (defends against future-dated forgeries) */
  i: number;
  /** random nonce so two tokens issued in the same second still differ */
  n: string;
}

export interface VerifyOk {
  ok: true;
  envId: string;
  userId: string;
  exp: number;
}
export interface VerifyErr {
  ok: false;
  reason:
    | "missing"
    | "malformed"
    | "bad-signature"
    | "expired"
    | "future-dated"
    | "no-secret";
}
export type VerifyResult = VerifyOk | VerifyErr;

// ─────────────────────────────────────────────────────────────────────
// Secret loading
// ─────────────────────────────────────────────────────────────────────

/**
 * Read STKIO_RUN_SECRET from the environment. We require it to be at
 * least 32 characters so a typo'd or empty value can't accidentally
 * become a "weak but valid" key. In production set it to the output of
 *   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
 */
export function getRunSecret(): string | null {
  const s = process.env[SECRET_ENV];
  if (!s || s.length < 32) return null;
  return s;
}

// ─────────────────────────────────────────────────────────────────────
// Encoding helpers (base64url, no padding)
// ─────────────────────────────────────────────────────────────────────

function b64urlEncode(buf: Buffer | string): string {
  const b = typeof buf === "string" ? Buffer.from(buf, "utf8") : buf;
  return b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(s: string): Buffer {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64");
}

function hmac(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

// ─────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────

export interface SignOptions {
  envId: string;
  userId: string;
  /** Optional override of token TTL in seconds. Default: TOKEN_TTL_SECONDS. */
  ttlSeconds?: number;
}

/**
 * Issue a signed run token. Returns null if STKIO_RUN_SECRET is missing
 * or too weak — callers MUST treat that as a hard configuration error
 * (don't fall back to "no auth"; that's exactly the bug we're fixing).
 */
export function signRunToken(
  opts: SignOptions,
): { token: string; exp: number } | null {
  const secret = getRunSecret();
  if (!secret) return null;

  const now = Math.floor(Date.now() / 1000);
  const ttl = Math.max(30, Math.min(opts.ttlSeconds ?? TOKEN_TTL_SECONDS, 30 * 60));
  const payload: TokenPayload = {
    e: opts.envId,
    u: opts.userId,
    x: now + ttl,
    i: now,
    n: randomBytes(8).toString("base64url"),
  };
  const payloadB64 = b64urlEncode(JSON.stringify(payload));
  const sigB64 = b64urlEncode(hmac(payloadB64, secret));
  return { token: `${payloadB64}.${sigB64}`, exp: payload.x };
}

/**
 * Verify a token. Returns a discriminated union so callers can give the
 * user a precise reason for rejection (missing vs. expired vs. forged).
 *
 * IMPORTANT: signature comparison uses `timingSafeEqual` to defeat the
 * classic short-circuit byte-compare side channel.
 */
export function verifyRunToken(token: string | null | undefined): VerifyResult {
  if (!token) return { ok: false, reason: "missing" };
  const secret = getRunSecret();
  if (!secret) return { ok: false, reason: "no-secret" };

  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) {
    return { ok: false, reason: "malformed" };
  }
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);

  let providedSig: Buffer;
  try {
    providedSig = b64urlDecode(sigB64);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const expectedSig = hmac(payloadB64, secret);
  if (
    providedSig.length !== expectedSig.length ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    return { ok: false, reason: "bad-signature" };
  }

  let payload: TokenPayload;
  try {
    payload = JSON.parse(b64urlDecode(payloadB64).toString("utf8")) as TokenPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    typeof payload.e !== "string" ||
    typeof payload.u !== "string" ||
    typeof payload.x !== "number" ||
    typeof payload.i !== "number"
  ) {
    return { ok: false, reason: "malformed" };
  }

  const now = Math.floor(Date.now() / 1000);
  // Reject tokens issued more than 60s in the future — clock skew tolerance.
  // (A wildly future-dated `iat` would otherwise let an attacker who
  // briefly compromised the secret mint long-lived tokens.)
  if (payload.i > now + 60) return { ok: false, reason: "future-dated" };
  if (payload.x <= now) return { ok: false, reason: "expired" };

  return { ok: true, envId: payload.e, userId: payload.u, exp: payload.x };
}

/**
 * Lightweight identifier sanitiser used when accepting a userId from the
 * client (anonymous session IDs). Limits length and character set so
 * clients can't smuggle structured data into the token's `u` field.
 */
export function sanitizeUserId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (trimmed.length < 4 || trimmed.length > 128) return null;
  if (!/^[A-Za-z0-9_\-:.]+$/.test(trimmed)) return null;
  return trimmed;
}

/** UUID v4 (or any UUID-shaped string) check for envId. */
export function isUuidLike(input: unknown): input is string {
  if (typeof input !== "string") return false;
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
    input,
  );
}
