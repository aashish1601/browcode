/**
 * Sliding-window in-memory rate limiter.
 *
 * Trade-offs (read this before reaching for Redis):
 *   • Lives in process memory, so each Vercel function instance has its
 *     own counter. With Vercel's typical fan-out you might therefore get
 *     up to N × the limit globally where N is the number of warm
 *     instances. For our use case (capping E2B blast radius) that's
 *     fine — we only need to stop the single-attacker-runs-a-loop case;
 *     a distributed attacker would also be hitting different IPs and
 *     the per-env atomic budget gate would still hold.
 *   • Memory grows with unique keys; we evict on access so practical
 *     usage is bounded by `maxKeys`.
 *
 * If you ever move to a multi-region deployment, swap the backing store
 * for Upstash Redis and keep this API.
 */

interface Bucket {
  /** Sorted ascending: timestamps (ms) of the most recent hits. */
  hits: number[];
}

interface LimiterOptions {
  /** Max requests per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Optional cap on tracked keys — older keys are dropped first. */
  maxKeys?: number;
}

export interface LimitResult {
  ok: boolean;
  /** Hits remaining in the current window after this request. */
  remaining: number;
  /** Unix ms when the window's oldest hit expires (i.e. when one slot frees). */
  resetAt: number;
  /** ms the caller should wait before retrying (0 if ok=true). */
  retryAfterMs: number;
}

export function createRateLimiter(opts: LimiterOptions) {
  const limit = Math.max(1, opts.limit | 0);
  const windowMs = Math.max(1_000, opts.windowMs | 0);
  const maxKeys = Math.max(64, opts.maxKeys ?? 5_000);

  // We use a Map so iteration order = insertion order; that lets us evict
  // the oldest key cheaply when we cross maxKeys.
  const buckets = new Map<string, Bucket>();

  function consume(key: string, cost = 1): LimitResult {
    const now = Date.now();
    const cutoff = now - windowMs;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { hits: [] };
      buckets.set(key, bucket);
    } else {
      // Refresh LRU: re-insert
      buckets.delete(key);
      buckets.set(key, bucket);
    }

    // Drop old hits — single linear scan; arrays stay tiny because we
    // also reject when full, so they cap at `limit` entries.
    while (bucket.hits.length > 0 && bucket.hits[0] < cutoff) {
      bucket.hits.shift();
    }

    if (bucket.hits.length + cost > limit) {
      const oldest = bucket.hits[0] ?? now;
      const resetAt = oldest + windowMs;
      return {
        ok: false,
        remaining: Math.max(0, limit - bucket.hits.length),
        resetAt,
        retryAfterMs: Math.max(0, resetAt - now),
      };
    }

    for (let i = 0; i < cost; i++) bucket.hits.push(now);

    // Evict oldest keys if we've exceeded the cap.
    while (buckets.size > maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }

    return {
      ok: true,
      remaining: Math.max(0, limit - bucket.hits.length),
      resetAt: now + windowMs,
      retryAfterMs: 0,
    };
  }

  function reset(key: string) {
    buckets.delete(key);
  }

  return { consume, reset };
}

// ─────────────────────────────────────────────────────────────────────
// Pre-built limiters (singletons so all routes share the same buckets)
//
// All numbers are deliberately low for an early-launch product: easy to
// raise once you've watched real traffic, hard to recover from a $5k
// E2B bill if you start them too high.
// ─────────────────────────────────────────────────────────────────────

/**
 * `/api/run-token` — minted per (userId|ip), the gate for getting a
 * cloud-run capability. 30 mints/min is way more than any real student
 * needs (one per page load + occasional refresh) but blocks brute-force
 * scripts cold.
 */
export const tokenIssueLimiter = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
});

/**
 * `/api/run-cloud` — actual cloud executions. Keyed per userId.
 * 10 runs/min == one run every 6s on sustained pace, with bursts to 10.
 * E2B sandboxes take ≥10s to spin up anyway.
 */
export const cloudRunLimiter = createRateLimiter({
  limit: 10,
  windowMs: 60_000,
});

/**
 * `/api/run-cloud` — global circuit breaker across ALL users on this
 * instance. Stops a single warm function instance from spawning more
 * than 60 concurrent sandboxes/minute even if 50 attackers each look
 * "polite" individually.
 */
export const cloudRunGlobalLimiter = createRateLimiter({
  limit: 60,
  windowMs: 60_000,
});

/**
 * `/api/pdf-to-template` — Gemini calls cost real money on paid tiers
 * and quota on the free tier. Per-user: 10 generations/hour.
 */
export const pdfTemplateLimiter = createRateLimiter({
  limit: 10,
  windowMs: 60 * 60_000,
});

/**
 * Best-effort client fingerprint. Used as a fallback rate-limit key
 * when we don't have a userId. Trusts standard proxy headers; fine for
 * our threat model (we want to slow down attackers, not authenticate
 * them).
 */
export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    // First IP in the chain is the original client.
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  // Vercel-specific
  const vercel = req.headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0]!.trim();
  return "unknown";
}
