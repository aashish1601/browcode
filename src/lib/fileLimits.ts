/**
 * Centralised limits for environment files.
 *
 * These limits are enforced in THREE places (defense in depth):
 *   1. Client UI (`/create`) — for immediate feedback when a teacher
 *      drags in too many or too-large files.
 *   2. `saveEnvironment` in `lib/store.ts` — on every write to Supabase.
 *      RLS doesn't gate row size, so this is the canonical check.
 *   3. `/api/run-cloud` — even if a token holder hand-crafts a request,
 *      we won't ship a 50 MB JSON blob to E2B.
 *
 * The cap targets are tuned to:
 *   • Stay well under Supabase's per-row JSONB practical ceiling.
 *   • Fit comfortably in Pyodide's virtual FS (browsers cap WASM heap
 *     to a few hundred MB and we don't want ONE env to dominate).
 *   • Keep cloud runs cheap — every file gets uploaded to E2B before
 *     execution, and uploads count toward sandbox lifetime.
 *
 * If a teacher legitimately needs more, the right answer is to host
 * the data in R2 / a public URL and `requests.get` it from inside the
 * environment. We're not trying to be a CDN.
 */

import type { EnvironmentFile } from "./types";

export const MAX_FILE_BYTES = 1 * 1024 * 1024; // 1 MB per individual file
export const MAX_TOTAL_BYTES = 5 * 1024 * 1024; // 5 MB summed across env
export const MAX_FILE_COUNT = 20; // hard cap on file count
export const MAX_FILENAME_LENGTH = 100;

/**
 * Sanitise a filename. We accept only:
 *   • alphanumeric + `_-.`
 *   • no leading dots (so `.bashrc`, `.env` etc. can't be smuggled in)
 *   • no path separators or `..`
 *
 * E2B writes uploads to `/home/user/${name}`, so a name like
 * `../../etc/passwd` would be a real path-traversal bug. This check is
 * the single source of truth for what filenames are legal.
 */
export function isSafeFilename(name: string): boolean {
  if (typeof name !== "string") return false;
  if (name.length === 0 || name.length > MAX_FILENAME_LENGTH) return false;
  if (name.startsWith(".")) return false;
  if (name.includes("..")) return false;
  if (name.includes("/") || name.includes("\\")) return false;
  // No control characters or NULs
  if (/[\u0000-\u001f\u007f]/.test(name)) return false;
  // Liberal but tight: a-z A-Z 0-9 . _ - ( ) [ ] space
  return /^[A-Za-z0-9._\-()[\] ]+$/.test(name);
}

export interface ValidateOk {
  ok: true;
  files: EnvironmentFile[];
  totalBytes: number;
}
export interface ValidateErr {
  ok: false;
  error: string;
}
export type ValidateResult = ValidateOk | ValidateErr;

/**
 * Returns the byte length of a string's UTF-8 encoding without spinning
 * up a full TextEncoder when called in tight loops.
 */
function utf8ByteLength(s: string): number {
  // Buffer is available in node and modern Edge runtimes.
  if (typeof Buffer !== "undefined") return Buffer.byteLength(s, "utf8");
  // Fallback for unusual runtimes — TextEncoder is universal in browsers.
  return new TextEncoder().encode(s).byteLength;
}

/**
 * Validate a list of EnvironmentFile entries against all caps. Returns
 * a normalised list (trimmed names, deduped) or a friendly error string
 * suitable for showing to a user.
 */
export function validateEnvironmentFiles(
  raw: unknown,
): ValidateResult {
  if (!Array.isArray(raw)) {
    return { ok: false, error: "files must be an array" };
  }
  if (raw.length > MAX_FILE_COUNT) {
    return {
      ok: false,
      error: `Too many files (${raw.length}). Limit is ${MAX_FILE_COUNT} per environment. Host bulk data via a URL the env fetches at runtime.`,
    };
  }

  const seen = new Set<string>();
  const cleaned: EnvironmentFile[] = [];
  let total = 0;

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as Partial<EnvironmentFile> | null | undefined;
    if (!entry || typeof entry !== "object") {
      return { ok: false, error: `files[${i}] is not an object` };
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const content = typeof entry.content === "string" ? entry.content : "";

    if (!isSafeFilename(name)) {
      return {
        ok: false,
        error: `Invalid filename "${name}". Use letters, numbers, dots, dashes and underscores; no path separators.`,
      };
    }
    if (seen.has(name)) {
      return { ok: false, error: `Duplicate file: ${name}` };
    }
    seen.add(name);

    const bytes = utf8ByteLength(content);
    if (bytes > MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `File "${name}" is ${(bytes / 1024 / 1024).toFixed(2)} MB; max is ${MAX_FILE_BYTES / 1024 / 1024} MB. Compress, trim, or fetch it from a URL at runtime.`,
      };
    }
    total += bytes;
    if (total > MAX_TOTAL_BYTES) {
      return {
        ok: false,
        error: `Total uploaded size exceeds ${MAX_TOTAL_BYTES / 1024 / 1024} MB at file "${name}". Drop some files or host larger data externally.`,
      };
    }

    const type =
      entry.type === "code" || entry.type === "readme" || entry.type === "data"
        ? entry.type
        : "data";
    cleaned.push({ name, content, type });
  }

  return { ok: true, files: cleaned, totalBytes: total };
}
