import type { NextConfig } from "next";

/**
 * COOP + COEP headers are REQUIRED for `SharedArrayBuffer` to be
 * available in the browser. Without `crossOriginIsolated`, SAB is
 * silently undefined and Pyodide's interrupt buffer is disabled —
 * which means a student running `while True: pass` cannot be stopped
 * and the Web Worker just spins until the tab is killed. We have a
 * watchdog timeout as a hard backstop, but the interrupt is the nicer
 * UX (raises KeyboardInterrupt, preserves logs).
 *
 * COEP modes:
 *   • `require-corp`  — every cross-origin resource must serve
 *     `Cross-Origin-Resource-Policy`. Strict; commonly breaks
 *     Supabase / CDN fetches.
 *   • `credentialless` — same isolation guarantee, but cross-origin
 *     fetches go through without credentials (cookies). All our
 *     cross-origin traffic uses Authorization headers (Supabase,
 *     Pyodide CDN, Gemini), so credentialless is the right tradeoff.
 *
 * Browser support for `credentialless`: Chrome/Edge 96+, Firefox 119+,
 * Safari 17+. Older browsers fall back to "no SAB", which is the
 * pre-fix behavior — students still get the watchdog.
 */
const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "credentialless" },
        ],
      },
    ];
  },
};

export default nextConfig;
