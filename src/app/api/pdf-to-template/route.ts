/**
 * POST /api/pdf-to-template
 * ─────────────────────────────────────────────────────────────────────
 * Reads a teacher-uploaded PDF (e.g. an experiment manual / lab sheet)
 * and asks Google Gemini to generate a structured stk.io environment
 * template from it: name, description, packages, default starter code,
 * and a list of tasks (title, instructions, starter code, expected
 * output, hints).
 *
 * Why Gemini natively (no `pdf-parse`):
 *   - Gemini reads PDFs directly via `inlineData`, including layout,
 *     tables, equations and figures captions — all useful for science
 *     / engineering lab manuals where text extraction usually mangles
 *     formulas and tables.
 *   - Has a generous free tier (gemini-2.5-flash) and supports forced
 *     JSON output via `responseMimeType` + `responseSchema`, so we
 *     don't have to babysit the model into emitting valid JSON.
 *
 * Request:  multipart/form-data
 *   - file: the PDF (required, max ~18 MB inline)
 *   - language: "python" | "javascript" | "sql"  (optional, default "python")
 *
 * Response: application/json
 *   { ok: true,  template: TemplateData }
 *   { ok: false, error: string }
 */

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { pdfTemplateLimiter, getClientIp } from "@/lib/rateLimit";

export const runtime = "nodejs";
// PDF upload + Gemini call usually finishes in 10-30s for small lab
// manuals; allow plenty of headroom.
export const maxDuration = 120;

const MAX_PDF_BYTES = 18 * 1024 * 1024; // 18 MB

// ─────────────────────────────────────────────────────────────────────
// Auth gate
// ─────────────────────────────────────────────────────────────────────
//
// This endpoint calls Google Gemini for every request. Gemini calls
// cost money on paid tiers and consume free-tier quota. We don't want
// random visitors burning that quota — only logged-in teachers (the
// only legitimate caller, from /create) should be able to hit it.
//
// We accept ONLY a valid Supabase access token. No anonymous fallback.

function getServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function authenticateTeacher(req: NextRequest): Promise<
  | { ok: true; userId: string }
  | { ok: false; status: number; error: string }
> {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!bearer) {
    return {
      ok: false,
      status: 401,
      error: "Sign in as a teacher to generate templates from PDFs.",
    };
  }
  const supabase = getServerClient();
  if (!supabase) {
    return {
      ok: false,
      status: 500,
      error: "Server is missing Supabase configuration.",
    };
  }
  const { data, error } = await supabase.auth.getUser(bearer);
  if (error || !data?.user?.id) {
    return {
      ok: false,
      status: 401,
      error: "Invalid or expired session. Sign in again.",
    };
  }
  return { ok: true, userId: data.user.id };
}

// ─────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────

interface GeneratedTask {
  title: string;
  instructions: string;
  starterCode: string;
  expectedOutput: string;
  hints: string[];
}

interface GeneratedTemplate {
  name: string;
  description: string;
  packages: string[];
  starterCode: string;
  tasks: GeneratedTask[];
}

// ─────────────────────────────────────────────────────────────────────
// Gemini schema (forces structured JSON output)
// ─────────────────────────────────────────────────────────────────────

const RESPONSE_SCHEMA = {
  type: "object",
  required: ["name", "description", "packages", "starterCode", "tasks"],
  properties: {
    name: {
      type: "string",
      description: "Short, student-friendly title (≤ 60 chars).",
    },
    description: {
      type: "string",
      description:
        "1-2 sentence summary of what students will learn / build. Plain prose, no markdown.",
    },
    packages: {
      type: "array",
      items: { type: "string" },
      description:
        "Python pip packages to preinstall (e.g. numpy, pandas, scikit-learn). Lowercase, no version specifiers unless the manual demands it. Empty array if no third-party packages are needed.",
    },
    starterCode: {
      type: "string",
      description:
        "Default code that loads when a student first opens the editor (used when no task is selected). Keep this short — actual per-task code goes in tasks[].starterCode.",
    },
    tasks: {
      type: "array",
      description:
        "Sequential exercises derived from the manual. Each task is one logical sub-problem with its own runnable starter code.",
      items: {
        type: "object",
        required: [
          "title",
          "instructions",
          "starterCode",
          "expectedOutput",
          "hints",
        ],
        properties: {
          title: { type: "string" },
          instructions: {
            type: "string",
            description:
              "Plain-text instructions shown to the student. Include the relevant theory recap from the manual, then a numbered list of what to implement. No markdown headings.",
          },
          starterCode: {
            type: "string",
            description:
              "Runnable scaffold. Imports, data setup, function signatures with `# TODO:` comments where the student fills in. Must execute without NameError before the student touches it (use `pass` or `...` placeholders inside TODO blocks).",
          },
          expectedOutput: {
            type: "string",
            description:
              "A short string that should appear in stdout when the task is solved correctly. Used for auto-grading. Empty string if not applicable.",
          },
          hints: {
            type: "array",
            items: { type: "string" },
            description:
              "Progressive hints, easiest first, last hint is a reference solution. 3-4 hints per task is ideal.",
          },
        },
      },
    },
  },
} as const;

// ─────────────────────────────────────────────────────────────────────
// Prompt
// ─────────────────────────────────────────────────────────────────────

function buildPrompt(language: string): string {
  return `You are an expert curriculum designer for stk.io, a platform that turns lab manuals into interactive coding environments.

You will be given a PDF of a single experiment / lab sheet. Convert it into a structured ${language} environment template that a teacher can publish in one click.

Rules:
1. Read the PDF carefully. Extract the experiment's title, course context, learning objectives, theory, and the explicit "Problem Description" / sub-problems.
2. Break the experiment into 1-4 sequential TASKS, where each task is one runnable sub-problem (e.g. "Single-layer perceptron for AND gate", "MLP for XOR", "Post-lab questions"). Don't make tasks too granular.
3. For each task:
   - title: short and concrete
   - instructions: 4-12 sentences of plain prose. Start with a brief "Theory recap" (2-4 bullet-style lines but use plain text, e.g. "• Perceptron: z = w·x + b ..."). Then a numbered list of what the student must implement.
   - starterCode: complete, runnable scaffolding. Real imports, real data structures, function signatures with bodies that are 'pass' or '...' under '# TODO N:' comments. The script must execute without errors before the student writes anything (so use placeholders that don't crash).
   - expectedOutput: a single short substring (e.g. "Converged!", "Accuracy: 1.0", "MSE:") that proves correctness. Use "" if not measurable.
   - hints: 3-4 progressive hints, easiest first. The LAST hint must be a complete reference solution prefixed with "Full reference solution:" so stuck students can compare.
4. packages: only include third-party pip packages that the manual actually requires. Prefer lightweight options: NumPy / Matplotlib / SciPy first; only add TensorFlow / PyTorch if the manual explicitly demands them (those packages take 30+ seconds to load). Never include stdlib modules.
5. starterCode (top-level): a 3-6 line "welcome" script — a print() call, imports, or a comment explaining how to pick a task. This is just the fallback when no task is active.
6. Use the {-1, +1} or {0, 1} encoding the manual specifies. Match its notation.
7. Keep the language ${language}. Don't drift into other languages.
8. Output ONLY valid JSON matching the response schema. No prose, no markdown fences.`;
}

// ─────────────────────────────────────────────────────────────────────
// Handler
// ─────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  // ── 1) Auth (teachers only) ──
  const authResult = await authenticateTeacher(req);
  if (!authResult.ok) {
    return NextResponse.json(
      { ok: false, error: authResult.error },
      { status: authResult.status },
    );
  }

  // ── 2) Rate limit per user + per IP ──
  const userKey = `u:${authResult.userId}`;
  const ipKey = `ip:${getClientIp(req)}`;
  for (const k of [userKey, ipKey]) {
    const lim = pdfTemplateLimiter.consume(k);
    if (!lim.ok) {
      const minutes = Math.ceil(lim.retryAfterMs / 60_000);
      return NextResponse.json(
        {
          ok: false,
          error:
            `You've hit the PDF-to-template limit. Try again in ~${minutes} minute${minutes === 1 ? "" : "s"}, ` +
            `or split the manual into smaller pieces.`,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(Math.ceil(lim.retryAfterMs / 1000)),
          },
        },
      );
    }
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "GEMINI_API_KEY is not configured. Add it to .env.local and restart the dev server. Free key: https://aistudio.google.com/apikey",
      },
      { status: 500 },
    );
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Invalid multipart body: ${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  const language = (formData.get("language") || "python").toString();

  if (!(file instanceof File)) {
    return NextResponse.json(
      { ok: false, error: "Upload a PDF in the 'file' form field." },
      { status: 400 },
    );
  }
  if (!file.type.includes("pdf") && !file.name.toLowerCase().endsWith(".pdf")) {
    return NextResponse.json(
      { ok: false, error: `Expected a PDF, got ${file.type || "unknown"}.` },
      { status: 400 },
    );
  }
  if (file.size === 0) {
    return NextResponse.json(
      { ok: false, error: "The uploaded PDF is empty." },
      { status: 400 },
    );
  }
  if (file.size > MAX_PDF_BYTES) {
    return NextResponse.json(
      {
        ok: false,
        error: `PDF too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max is ${MAX_PDF_BYTES / 1024 / 1024} MB. Try compressing the file or splitting it into a single experiment.`,
      },
      { status: 400 },
    );
  }

  // Convert to base64 for Gemini's inlineData payload.
  const arrayBuf = await file.arrayBuffer();
  const base64 = Buffer.from(arrayBuf).toString("base64");

  const body = {
    contents: [
      {
        parts: [
          { inline_data: { mime_type: "application/pdf", data: base64 } },
          { text: buildPrompt(language) },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.4,
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  // gemini-2.5-flash is fast + free-tier friendly. If it fails (e.g. quota),
  // surface the upstream error verbatim — teachers can rotate keys.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Network error calling Gemini: ${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 502 },
    );
  }

  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => "");
    let parsedMsg = errText;
    try {
      const j = JSON.parse(errText);
      parsedMsg = j?.error?.message || errText;
    } catch {
      // leave as raw text
    }
    return NextResponse.json(
      {
        ok: false,
        error: `Gemini API error (${upstream.status}): ${parsedMsg.slice(0, 500)}`,
      },
      { status: 502 },
    );
  }

  let geminiJson: unknown;
  try {
    geminiJson = await upstream.json();
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Gemini returned non-JSON: ${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 502 },
    );
  }

  // Extract the text part. Gemini may wrap the JSON in candidates[0].content.parts[0].text.
  const candidates =
    (geminiJson as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }> })?.candidates ?? [];
  const finishReason = candidates[0]?.finishReason;
  const textPart = candidates[0]?.content?.parts?.[0]?.text;

  if (!textPart) {
    return NextResponse.json(
      {
        ok: false,
        error: `Gemini returned no text${finishReason ? ` (finish: ${finishReason})` : ""}. The PDF may be scanned/image-only — try a text-based PDF.`,
      },
      { status: 502 },
    );
  }

  let template: GeneratedTemplate;
  try {
    template = JSON.parse(textPart) as GeneratedTemplate;
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `Gemini's JSON was malformed: ${err instanceof Error ? err.message : String(err)}. First 200 chars: ${textPart.slice(0, 200)}`,
      },
      { status: 502 },
    );
  }

  // Defensive normalisation — even with a schema, fields can come back undefined.
  const cleaned: GeneratedTemplate = {
    name: String(template.name ?? "").trim() || "Untitled Experiment",
    description: String(template.description ?? "").trim(),
    packages: Array.isArray(template.packages)
      ? template.packages
          .map((p) => String(p ?? "").trim().toLowerCase())
          .filter(Boolean)
      : [],
    starterCode:
      String(template.starterCode ?? "").trim() ||
      "# Pick a task from the left panel to begin.\n",
    tasks: Array.isArray(template.tasks)
      ? template.tasks.map((t, i) => ({
          title: String(t?.title ?? `Task ${i + 1}`).trim(),
          instructions: String(t?.instructions ?? "").trim(),
          starterCode: String(t?.starterCode ?? "").trim(),
          expectedOutput: String(t?.expectedOutput ?? "").trim(),
          hints: Array.isArray(t?.hints)
            ? t.hints.map((h) => String(h ?? "").trim()).filter(Boolean)
            : [],
        }))
      : [],
  };

  return NextResponse.json({ ok: true, template: cleaned });
}
