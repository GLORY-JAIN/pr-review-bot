# Learning notes — PR Review Bot

Plain-language notes for each phase. The rule: if you can't explain it in
your own words, we don't move to the next phase.

---

## Phase 1: Webhooks and signature verification

### Webhooks vs polling

Our bot needs to know when a PR is opened. Two ways:

- **Polling:** our server asks GitHub every minute, "any new PRs? …now? …now?"
  Wasteful, slow (up to a minute late), and burns API rate limit.
- **Webhook:** we give GitHub a URL and say "call *me* when something
  happens." GitHub sends an HTTP POST to `/api/webhook` the moment a PR is
  opened. Instant, and zero wasted requests.

A webhook is just an HTTP request *from* GitHub *to* us — the reverse of the
usual direction, where our code calls GitHub's API. The request carries
headers telling us what happened (`x-github-event: pull_request`) and a JSON
body describing the PR.

**The catch:** our webhook URL is public. Anyone on the internet can POST to
it and pretend to be GitHub — "PR #999 opened, please review (and spend your
LLM budget)!" That's why verification exists.

### HMAC signatures: proving it's really GitHub

When we create the webhook, we invent a **secret** and give it to GitHub.
Only GitHub and our server know it. For every delivery, GitHub computes:

```
signature = HMAC-SHA256(secret, raw request body)
```

and sends it in the `x-hub-signature-256` header. Our server computes the
same HMAC with our copy of the secret. If the two match, two things are
proven at once:

1. **Authenticity** — the sender knew the secret, so it's GitHub.
2. **Integrity** — the body wasn't changed in transit; even one flipped
   character produces a completely different signature.

HMAC is a *keyed* hash. A plain hash (SHA-256 of the body) would prove
nothing, because anyone can hash a fake body. Mixing in the secret is what
makes it unforgeable without knowing the secret. The secret itself is never
sent over the wire — only the result of mixing it in.

This is also why the secret lives in an environment variable
(`GITHUB_WEBHOOK_SECRET`) and `.env.local` is in `.gitignore` from the very
first commit. A secret in git history is a secret leaked forever — remember
HireX's committed `.env`.

### Timing attacks and `timingSafeEqual`

Comparing signatures with `===` looks fine but leaks information. String
comparison stops at the first mismatching character, so a guess that's
correct for the first 10 characters takes measurably longer to reject than
one wrong at character 1. An attacker sending millions of guesses and
measuring response times can recover the correct signature **one character
at a time**.

`crypto.timingSafeEqual` always compares every byte, taking the same time
whether the mismatch is at the start or the end. No timing signal, no leak.
One quirk: it *throws* if the two buffers have different lengths, so our
code validates the header format (`sha256=` + 64 hex chars) and checks
lengths first — malformed input returns `false`, never a crash.

### Raw body vs parsed JSON

The signature is computed over the **exact bytes** GitHub sent. If we parse
the JSON first and re-serialise it, tiny differences creep in — whitespace,
key order, unicode escaping — and the HMAC won't match even for a genuine
delivery. So the route handler reads `request.text()` first, verifies, and
*only then* calls `JSON.parse`. Order: **raw → verify → parse → trust.**

### Status codes are part of the design

- `401` — signature invalid: forged or tampered, reject.
- `202 Accepted` — valid PR event we care about: "received, work happens
  async." (Reviewing takes seconds; webhooks should respond fast.)
- `200` — valid but uninteresting event (`ping`, PR closed, label added):
  acknowledge so GitHub doesn't mark it failed and retry.
- `500` — our secret isn't configured: our bug, and we refuse to accept
  unverified events rather than fail open.

### Idempotency preview (Phase 4)

GitHub delivers webhooks **at least once**: if our server is slow or down,
GitHub retries, and the same event can arrive twice. Without protection,
we'd post duplicate reviews. The fix, coming in Phase 4: key each review by
**PR number + head commit SHA** — if we've already reviewed that exact
commit, skip. Notice Phase 1 already logs the head SHA; that's the future
idempotency key. "Design for duplicate delivery" is a sentence interviewers
love to hear.

### Explain-back questions (answer these before Phase 2)

1. A PR is opened. Walk through everything that happens, step by step,
   until our server responds — and say which status code it returns and why.
2. An attacker finds our webhook URL and POSTs a fake `pull_request`
   payload. Exactly where and how does our code stop them? What would they
   need to succeed?
3. Why do we read the raw body instead of calling `request.json()` first?
   And why is `===` the wrong way to compare signatures?
