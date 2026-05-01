# stk.io — Deployment Checklist

This document is the source of truth for taking stk.io from a working
local dev server to a public production environment teachers and
students can hit. Read it once before deploying; come back to it any
time the production app behaves differently from local.

---

## TL;DR — the five things you must get right

1. **Set `STKIO_RUN_SECRET` to the EXACT same value in Vercel that you
   have in `.env.local`.** Different secrets break every cloud run.
2. **Set `SUPABASE_SERVICE_ROLE_KEY` in Vercel.** Without it, atomic
   budget tracking is disabled and concurrent runs can overspend.
3. **Rotate any keys that ever appeared in chat / screenshots / commit
   history.** Treat them as compromised; rotation costs nothing.
4. **Toggle email verification ON in the Supabase dashboard before
   announcing the product.** Once you have unverified accounts in the
   table you can't retroactively verify them.
5. **Apply the SQL migrations in order** before the first deploy
   (`supabase-schema.sql`, then any `supabase-migration-vN-*.sql` files
   in numeric order).

---

## Required environment variables

These are the variables the production server reads. All of them must
be set in **Vercel → Project → Settings → Environment Variables** for
the `Production` (and `Preview`, if you use it) scopes.

| Name | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | yes | Supabase project URL. Public — appears in the browser bundle. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | Supabase anon (public) key. Browsers use this; protected by RLS. |
| `SUPABASE_SERVICE_ROLE_KEY` | yes (prod) | Server-only key with bypass RLS. Required for atomic budget RPCs. |
| `STKIO_RUN_SECRET` | yes | HMAC secret for run tokens. **Must match what client and server use to sign/verify.** |
| `E2B_API_KEY` | yes (cloud runs) | E2B sandbox API key. Without it cloud execution returns 503. |
| `GEMINI_API_KEY` | yes (PDF→template) | Google Gemini API key for the PDF-to-template AI flow. |

### Generating `STKIO_RUN_SECRET`

This is a single 48-byte random value, base64url encoded. The same
value goes in `.env.local` (for local dev) and in Vercel's environment
variables (for production). Never hand-edit it; use one of:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

```bash
openssl rand -base64 48 | tr '+/' '-_' | tr -d '='
```

> **The most common deployment mistake:** generating one secret
> locally, generating a *different* secret in Vercel. The server can
> still mint tokens, but the client thinks it has a valid token while
> the server fails verification — every cloud run dies with a
> `401 Cloud run rejected: bad-signature`. If you see that error in
> production, your two secrets don't match.

If you ever rotate `STKIO_RUN_SECRET`, every in-flight token becomes
invalid (5-minute TTL means at most a 5-minute window of failures
while clients re-mint). That's intentional — token rotation is your
nuclear option after a leak.

---

## Database migrations

Before the first deploy, run these in the Supabase SQL editor in order:

1. `supabase-schema.sql` — base tables, RLS policies, triggers.
2. `supabase-migration-v2-*.sql` — execution-mode column, etc.
3. `supabase-migration-v3-*.sql` — anonymous-session presence.
4. `supabase-migration-v4-*.sql` — task ordering.
5. `supabase-migration-v5-budget-atomic.sql` — atomic budget RPCs
   (`try_charge_cloud_seconds`, `refund_cloud_seconds`).

If you skip v5, the cloud run path falls back to the old race-prone
read-then-write logic. The server will log a single warning per
process if `SUPABASE_SERVICE_ROLE_KEY` is also unset — that's the
signal that production is running in degraded mode.

To verify v5 took effect:

```sql
select proname from pg_proc where proname like '%cloud_seconds%';
-- Should list both try_charge_cloud_seconds and refund_cloud_seconds.
```

---

## Supabase dashboard settings

Go to **Authentication → Providers → Email**:

- [ ] **Confirm email**: ON. Required so attackers can't sign up with
      arbitrary addresses to consume teacher quota.
- [ ] **Secure email change**: ON.
- [ ] **Allowed email providers**: leave default unless you want to
      whitelist your institution's domain.

Go to **Authentication → URL Configuration**:

- [ ] **Site URL**: `https://your-domain.com` (the bare production URL).
- [ ] **Redirect URLs**: add the production URL and any preview URLs
      you want auth callbacks to land on.

---

## Cross-Origin Isolation (COOP/COEP)

`next.config.ts` ships with:

```ts
{ key: "Cross-Origin-Opener-Policy", value: "same-origin" }
{ key: "Cross-Origin-Embedder-Policy", value: "credentialless" }
```

These are required for `SharedArrayBuffer`, which Pyodide uses for the
**Stop button** (KeyboardInterrupt during a runaway loop). Without
them, the worker's interrupt buffer is silently disabled and the only
way to stop `while True:` is the watchdog timeout (60s) plus a hard
worker restart. The watchdog is a backstop — the interrupt is the
nicer UX.

If after deploy you start seeing `ERR_BLOCKED_BY_RESPONSE` errors for
specific cross-origin assets, the *correct* fix is to make those
assets serve `Cross-Origin-Resource-Policy: cross-origin` —
**don't relax COEP back to nothing**, that re-disables interrupts.

---

## Key rotation

If a key has appeared in:

- a screenshot you posted anywhere,
- a chat transcript with an AI,
- a public git commit,
- a Slack message in a channel >5 people,

…treat it as leaked. Rotation is free and takes minutes:

- **E2B**: dashboard → API Keys → regenerate. Update `E2B_API_KEY` in
  Vercel and `.env.local`.
- **Google Gemini**: Google AI Studio → API Keys → delete the leaked
  key, create a new one. Update `GEMINI_API_KEY`.
- **Supabase service role**: Supabase dashboard → Settings → API →
  rotate. Update `SUPABASE_SERVICE_ROLE_KEY`. (Anon key rotation also
  possible but rarely necessary; it's protected by RLS.)
- **`STKIO_RUN_SECRET`**: regenerate locally and update Vercel. Plan
  for a ~5-minute window where in-flight tokens fail.

---

## Pre-launch checklist

- [ ] `.env.local` is in `.gitignore` and not committed.
- [ ] All required env vars are set in Vercel (table above).
- [ ] All SQL migrations have been applied.
- [ ] Supabase email confirmation is ON.
- [ ] Cloud run path tested end-to-end with a brand-new account.
- [ ] PDF-to-template tested with an actual lab PDF.
- [ ] Tested on a phone — instructions / code / output tabs work; Run
      switches to output; Stop kills a `while True:`.
- [ ] You know how to look at Vercel logs when something fails.

---

## Operational gotchas

- **`Failed to fetch` from a student running in cloud mode** is almost
  always one of: missing E2B key, missing run secret, or budget at 0.
  Check the server logs first — the route returns a structured JSON
  error with the reason.
- **`401 Cloud run rejected: bad-signature`** = secret mismatch
  between issuer and verifier. Most often: deployed before setting
  `STKIO_RUN_SECRET` in Vercel.
- **Hydration mismatches in dev** are usually browser extensions
  injecting attributes. They go away in production builds. Don't
  chase them unless they appear without any extensions installed.
