# PR Review Bot

A GitHub bot that reviews pull requests with an LLM: when a PR is opened or
updated, it fetches the diff, asks an LLM for a structured review (summary,
bugs/risks, style, missing tests, verdict), and posts it as a review comment.

Built in phases as a learning project — see [`LEARNING.md`](./LEARNING.md)
for the concepts behind each phase.

## Status: Phase 4 — webhook + diff + AI review + idempotent PR comment

What works now:

- `POST /api/webhook` receives GitHub webhook deliveries.
- Every delivery is verified with HMAC-SHA256 against `GITHUB_WEBHOOK_SECRET`
  (`x-hub-signature-256` header, constant-time comparison). Forged or
  tampered deliveries get `401`.
- `pull_request` events with action `opened`, `synchronize`, or `reopened`
  are recognised, logged, and acknowledged with `202 Accepted`.
- All other events are acknowledged with `200` and ignored, so GitHub
  doesn't retry them.
- Unit tests cover valid, invalid, missing, malformed, and tampered
  signatures (`npm test`).

Phase 2 adds diff fetching:

- On an accepted `pull_request` event, the bot calls
  `GET /repos/{owner}/{repo}/pulls/{number}/files` (paginated,
  `per_page=100`, capped at 10 pages) using `GITHUB_TOKEN`.
- The diff is processed before any LLM sees it: lockfiles, generated
  output, minified assets, and binary files are skipped **with recorded
  reasons**; per-file (8k chars) and total (60k chars) budgets truncate
  oversized patches with a visible marker.
- Rate limits, 401/403/404, and timeouts are mapped to clear errors. A
  missing token or API failure never fails the webhook — the delivery is
  still acknowledged with `202` and the problem is logged.
- 19 unit tests cover signatures, diff processing, and the API client
  (mocked fetch: pagination, error mapping, rate limits).

Phase 3 adds the AI review:

- The processed diff goes to an LLM via any **OpenAI-compatible** chat
  completions API (default: Gemini free tier). Provider/model are env
  vars (`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`) — switching providers
  is config, not code.
- The model must return **structured JSON** (summary, verdict, findings
  with severity/file/line, missing tests, positives), validated with
  **Zod** before anything downstream touches it. Invalid output gets
  exactly one repair retry; a second failure — or a missing API key, or
  a provider outage — falls back to a deterministic, clearly-labelled
  heuristic review (debugger/console.log/TODO/`any` detection, large-file
  and missing-test warnings). The webhook never crashes over the LLM.
- **Prompt-injection defence:** PR title/body/diff are untrusted input.
  They are delimited as data, closing tags inside them are defanged, and
  the system prompt instructs the model to never follow instructions
  embedded in code or PR text.
- The validated review is rendered as GitHub-flavoured markdown
  (`src/lib/format.ts`), and the webhook response/log include verdict,
  finding counts, and whether the review was AI or fallback.

Phase 4 posts the review to the PR, idempotently:

- The review is posted as **one living comment** per PR. A hidden HTML
  marker in the comment body (`<!-- pr-review-bot:owner/repo#12@<sha> -->`)
  records which commit was reviewed. Before posting, the bot lists the
  PR's comments and decides: same head SHA → **skip** (duplicate webhook
  delivery), older SHA → **update** that comment in place (new commits),
  no marker → **create**. GitHub delivers webhooks at-least-once, so
  without this, redeliveries would spam duplicate reviews.
- Safety rails: never posts on closed/merged PRs, caps the body under
  GitHub's 65,536-char comment limit (marker survives truncation), and a
  missing token / failed post still returns `202` with
  `comment: {action: "failed", reason}` in the response and log.
- `GITHUB_TOKEN` now needs **Pull requests: Read and write** (was
  read-only in Phase 2/3) — widened deliberately, still only for the
  selected repos, nothing else.
- 61 unit tests cover signatures, diff processing, the AI review, the
  marker/decision logic, and the comment endpoints (mocked fetch — no
  network, no real keys in tests).

Not yet: database + dashboard (Phase 5), deployment (Phase 6).

### Getting a free Gemini API key

1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in.
2. **Create API key** (free tier is enough for this project).
3. Put it in `.env.local` as `LLM_API_KEY=...` — never commit it or paste
   it into chat. `.env.local` is git-ignored.
4. Confirm the model name available to your key in AI Studio; if it
   differs from the default, set `LLM_MODEL` in `.env.local`.

## Architecture flow

```
PR opened/updated on GitHub
        │
        ▼  POST /api/webhook  (x-github-event, x-hub-signature-256)
┌─────────────────────────────────────────────────┐
│ 1. Read raw body                                │
│ 2. Verify HMAC signature ── invalid → 401       │
│ 3. Parse JSON                                   │
│ 4. pull_request + opened/synchronize/reopened?  │
│      yes → fetch PR files → process diff        │
│            (skip noise, apply budgets)          │
│          → AI review (Zod-validated, fallback   │
│            heuristics if LLM unavailable)      │
│          → list PR comments → marker check →    │
│            create / update / skip → 202         │
│      no → 200 (ignore)                          │
└─────────────────────────────────────────────────┘
        │  (Phase 5+) store review → dashboard
```

## Run locally

```bash
npm install
cp .env.example .env.local   # then set a real GITHUB_WEBHOOK_SECRET
npm run dev                  # http://localhost:3000
```

Generate a strong secret with `openssl rand -hex 32`. The same value goes
into the webhook settings on GitHub (repo → Settings → Webhooks) when the
bot is deployed. `.env.local` is git-ignored — never commit real secrets.

### Creating the GitHub token (least privilege)

1. GitHub → Settings → Developer settings → **Fine-grained tokens** →
   Generate new token.
2. Repository access: **Only select repositories** → the repo(s) the bot
   reviews.
3. Permissions → Repository permissions → **Pull requests: Read and
   write**. (Metadata: Read-only is added automatically.) Read-only was
   enough for Phases 2–3; Phase 4 posts the review comment, so the token
   was widened deliberately — and only that far. No Contents, Actions,
   or admin permissions: if this token ever leaks, the worst it can do
   is comment on PRs in the selected repos.
4. Set a short expiry (30–90 days) and put the token in `.env.local` as
   `GITHUB_TOKEN`. Never commit it.

## Test it

Unit tests:

```bash
npm test
```

End-to-end with curl. Start the dev server with a known secret, then sign a
sample payload the same way GitHub would and send it:

```bash
# terminal 1
GITHUB_WEBHOOK_SECRET=dev-secret npm run dev

# terminal 2
PAYLOAD='{"action":"opened","number":12,"pull_request":{"number":12,"title":"Add login","head":{"sha":"abc123"}},"repository":{"full_name":"GLORY-JAIN/pr-review-bot"}}'
SIGNATURE="sha256=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hmac 'dev-secret' | awk '{print $2}')"

curl -i -X POST http://localhost:3000/api/webhook \
  -H 'Content-Type: application/json' \
  -H 'X-GitHub-Event: pull_request' \
  -H 'X-GitHub-Delivery: test-delivery-1' \
  -H "X-Hub-Signature-256: $SIGNATURE" \
  -d "$PAYLOAD"
# → 202 Accepted, {"ok":true,"accepted":true,...}
```

Try breaking it: change `"number":12` in the payload *after* signing, or
sign with the wrong secret — you should get `401 invalid signature`. Send
`X-GitHub-Event: ping` with a valid signature and you should get `200`
with `"accepted":false`.

### End-to-end with a real PR (Phase 4)

GitHub needs a public URL to deliver webhooks to, so for local testing
expose your dev server with a tunnel (e.g. `ngrok http 3000` or
Cloudflare Tunnel), or deploy a preview (Phase 6 does this properly on
Vercel). Then:

1. In the target repo: Settings → Webhooks → Add webhook. Payload URL =
   `<your-public-url>/api/webhook`, content type `application/json`,
   secret = your `GITHUB_WEBHOOK_SECRET`, events = **Pull requests**
   only.
2. Make sure `.env.local` has `GITHUB_TOKEN` with **Pull requests: Read
   and write** on that repo, plus `LLM_API_KEY` for a real AI review
   (without it you get the labelled heuristic fallback — still posted).
3. Open a test PR. Within seconds the bot's review comment should
   appear. Push another commit: the **same comment updates** with an
   "Updated for commit …" footer instead of a second comment appearing.
   Redeliver the webhook from Settings → Webhooks → Recent deliveries:
   the response shows `comment.action: "skipped"` and nothing changes
   on the PR. That is idempotency working.

## Stack

Next.js (App Router) + TypeScript, Vitest for tests. PostgreSQL/Prisma,
an LLM API, and Vercel deployment arrive in later phases.
