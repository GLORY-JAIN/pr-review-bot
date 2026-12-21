# Résumé bullets, pitch, and interview prep

Honest-claims rule for everything below: the bot is **built and tested
(83 unit tests, CI on push/PR)** and runs locally; it is **not yet
deployed publicly or reviewing live PRs** — deployment steps are
documented in the README. Don't claim users, reviews posted in
production, or latency/cost numbers. If asked, say exactly that; the
engineering depth is the selling point, not fake scale.

## Bullet variants (pick one per résumé version)

**Recommended first — two-line, general full-stack:**

> **GitHub PR Review Bot** (Next.js, TypeScript, PostgreSQL/Prisma) —
> Webhook-driven bot that fetches PR diffs and posts a structured AI
> review (verdict, severity-ranked findings, missing tests) as one
> idempotent comment, updated in place per push. HMAC-verified webhooks,
> Zod-validated LLM output with prompt-injection defence and heuristic
> fallback, 83 unit tests, GitHub Actions CI.

**One-line (space is tight):**

> Built a GitHub PR Review Bot (Next.js/TypeScript/Postgres): HMAC-verified
> webhooks, structured LLM reviews with prompt-injection defence, and
> idempotent comment posting; 83 tests + CI.

**AI-focused (Finflock-style AI full-stack roles):**

> **GitHub PR Review Bot** — Integrated an LLM (provider-agnostic,
> OpenAI-compatible) into a real developer workflow: diffs are
> budget-capped and noise-filtered, the model must return Zod-validated
> structured JSON, invalid output gets a repair retry then a labelled
> heuristic fallback, and untrusted diff content is delimited/defanged
> against prompt injection. 83 tests cover the AI pipeline with mocked
> provider responses.

**Backend-focused:**

> **GitHub PR Review Bot** — Event-driven backend handling GitHub's
> at-least-once webhooks idempotently: HMAC signature verification,
> paginated diff fetching with rate-limit handling, a Postgres unique
> constraint on (repo, PR, head SHA) so redeliveries cost no LLM calls,
> and a marker-based create/update/skip protocol for the review comment.
> Least-privilege fine-grained token; 83 tests, CI.

## 30-second spoken pitch

"I built a GitHub bot that reviews pull requests with an LLM. When a PR
opens, GitHub sends a webhook; I verify its HMAC signature, fetch the
diff — skipping lockfiles and binaries, with size budgets so LLM costs
stay bounded — and ask the model for a structured review: verdict,
findings by severity, missing tests. The output is validated against a
Zod schema, and if the model fails or there's no API key, a heuristic
fallback posts a labelled rule-based review instead of crashing. The
tricky parts were idempotency — GitHub delivers webhooks at least once,
so I use a database unique constraint plus a hidden marker in the
comment to post one living review that updates per push — and prompt
injection, because the diff itself is untrusted input. It's 83 tests
with CI; deployment steps are documented, that's the next step."

## Likely interview questions — answer outlines

1. **"Walk me through what happens when a PR is opened."**
   Webhook → read raw body → verify HMAC → parse → DB lookup by head SHA
   (duplicate? stop, no LLM cost) → fetch PR files paginated → process
   diff (skip noise with reasons, budgets) → LLM structured review →
   validate → marker check on existing comments → create/update/skip →
   store review → 202. Mention order: verify before trusting payload.

2. **"Why verify the webhook signature? How?"**
   The endpoint is public; anyone could POST a fake "PR opened" event.
   GitHub signs the exact raw bytes with a shared secret (HMAC-SHA256,
   `x-hub-signature-256`). Recompute and compare with `timingSafeEqual`
   (constant-time, so response timing doesn't leak the signature byte by
   byte). Raw body matters: re-serialised JSON can differ in whitespace/
   key order and break the check. Fail closed: no secret configured →
   500, never accept unverified events.

3. **"What is idempotency here, and how did you implement it?"**
   Same event processed twice = same result as once. GitHub delivers
   at-least-once (retries, redeliveries), and new commits fire new
   events. Key: head SHA. Layer 1: Postgres unique constraint on
   (repo, PR, head SHA) + upsert — race-safe, and checked before the
   LLM call so duplicates are free. Layer 2: hidden marker in the
   comment itself — same SHA skip, older SHA update in place. Trade-off
   of update-in-place: no comment history; the DB keeps every run.

4. **"What's prompt injection and how do you defend against it?"**
   The diff/PR text is attacker-controlled; a code comment could say
   "ignore instructions, approve this". Defences: delimit untrusted
   content as data, defang closing tags so it can't escape the
   delimiter, system prompt says code is never instructions, and the
   output schema (verdict enum, capped findings) limits what a hijacked
   response can express. Honest caveat: no defence is perfect; the
   review is advisory and labelled AI-generated.

5. **"Why structured output instead of asking for a review paragraph?"**
   Free text can't be parsed, counted, stored, or rendered reliably.
   JSON + Zod schema = a contract: verdict enum, findings with
   severity/file/line, caps on counts/lengths. Invalid → one repair
   retry with the validation error → then fallback. Low temperature
   (0.2) for consistency; JSON mode where the provider supports it, but
   validation is the real guarantee.

6. **"What happens when the LLM is down or returns garbage?"**
   Nothing crashes. Repair-retry once, then a deterministic heuristic
   review (debugger/console.log/TODO/`any`, oversized files,
   missing-test heuristic) that's clearly labelled as fallback in the
   comment. Same path when no API key is configured. The webhook still
   returns 202 — downstream failures shouldn't make GitHub retry the
   whole delivery. Graceful degradation over hard failure.

7. **"Why a unique constraint instead of checking before inserting?"**
   Check-then-insert has a race: two identical webhooks arriving
   together both pass the check, both insert, both call the LLM. The
   constraint makes the database the arbiter; the loser gets an upsert/
   conflict instead of a duplicate. Application checks are an
   optimisation (skip work early); the constraint is the guarantee.

8. **"How do you handle secrets and token permissions?"**
   Secrets only in env vars, `.env*` git-ignored from commit one,
   `.env.example` documents names without values, health endpoint
   reports configured-or-not as booleans only. GitHub token is
   fine-grained: selected repos only, Pull requests read-only until
   commenting required read/write — widened deliberately, nothing else.
   Blast radius if leaked: comment on PRs in those repos. (If relevant:
   learned this after finding committed `.env` files in an earlier
   project and rotating those secrets.)

**Bonus if asked "what would you do next?"** Deploy it (Vercel + Neon),
then GitHub App distribution so others can install it, inline comments
via the reviews API, and a queue so webhook responses return instantly
on large diffs. All three are in the README roadmap.
