# PR Review Bot

A GitHub bot that reviews pull requests with an LLM: when a PR is opened or
updated, it fetches the diff, asks an LLM for a structured review (summary,
bugs/risks, style, missing tests, verdict), and posts it as a review comment.

Built in phases as a learning project — see [`LEARNING.md`](./LEARNING.md)
for the concepts behind each phase.

## Status: Phase 2 — webhook + diff fetching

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

Not yet: LLM review (Phase 3), posting comments (Phase 4), database +
dashboard (Phase 5), deployment (Phase 6).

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
│            (skip noise, apply budgets) → 202    │
│      no → 200 (ignore)                          │
└─────────────────────────────────────────────────┘
        │  (Phase 3+) LLM review → post comment → store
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
3. Permissions → Repository permissions → **Pull requests: Read-only**.
   (Metadata: Read-only is added automatically.) Nothing else — Phase 2
   only reads. Posting comments in Phase 4 will need write access, and
   we'll widen the token then, deliberately.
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

## Stack

Next.js (App Router) + TypeScript, Vitest for tests. PostgreSQL/Prisma,
an LLM API, and Vercel deployment arrive in later phases.
