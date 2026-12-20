import { verifyGitHubSignature } from "@/lib/webhook";

/**
 * POST /api/webhook — receives GitHub webhook deliveries.
 *
 * Phase 1 scope: verify the delivery really came from GitHub, recognise
 * pull_request events we care about, log them, and acknowledge. Fetching
 * the diff and posting a review come in later phases.
 *
 * Order matters here:
 *   1. Read the RAW body (signature is computed over exact bytes).
 *   2. Verify the signature BEFORE trusting anything in the payload.
 *   3. Only then parse JSON and act on it.
 */

// Actions that mean "there is new code to review".
const REVIEWABLE_ACTIONS = new Set(["opened", "synchronize", "reopened"]);

type PullRequestPayload = {
  action?: string;
  number?: number;
  pull_request?: {
    number?: number;
    title?: string;
    head?: { sha?: string };
  };
  repository?: { full_name?: string };
};

export async function POST(request: Request) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    // Misconfiguration on our side. Never log the secret (or its absence
    // beyond this generic message) and never accept unverified events.
    console.error("webhook: GITHUB_WEBHOOK_SECRET is not configured");
    return Response.json(
      { ok: false, error: "webhook not configured" },
      { status: 500 },
    );
  }

  // 1. Raw body first — request.json() would re-serialise and could change
  //    whitespace/key order, breaking the signature check.
  const rawBody = await request.text();

  // 2. Verify before trusting the payload.
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyGitHubSignature(rawBody, signature, secret)) {
    console.warn("webhook: rejected delivery with invalid signature");
    return Response.json(
      { ok: false, error: "invalid signature" },
      { status: 401 },
    );
  }

  // 3. Signature is valid, so the payload is safe to parse.
  let payload: PullRequestPayload;
  try {
    payload = JSON.parse(rawBody) as PullRequestPayload;
  } catch {
    return Response.json({ ok: false, error: "invalid JSON" }, { status: 400 });
  }

  const event = request.headers.get("x-github-event");
  const deliveryId = request.headers.get("x-github-delivery");
  const action = payload.action;

  if (event === "pull_request" && action && REVIEWABLE_ACTIONS.has(action)) {
    const repository = payload.repository?.full_name ?? "unknown";
    const prNumber = payload.pull_request?.number ?? payload.number ?? null;
    const headSha = payload.pull_request?.head?.sha ?? null;

    // Structured log line (no secrets, no full payload). In Phase 2 this
    // is where diff fetching will be triggered; the head SHA will be our
    // idempotency key so a redelivered webhook doesn't double-review.
    console.log(
      JSON.stringify({
        msg: "webhook: reviewable pull_request event",
        deliveryId,
        action,
        repository,
        prNumber,
        headSha,
      }),
    );

    // 202 Accepted: "received and understood, work will happen async".
    return Response.json(
      {
        ok: true,
        accepted: true,
        event,
        action,
        repository,
        pullRequest: { number: prNumber, headSha },
      },
      { status: 202 },
    );
  }

  // Everything else (ping, closed, labelled, other event types): acknowledge
  // with 200 so GitHub doesn't mark the delivery as failed and retry.
  return Response.json({ ok: true, accepted: false, event, action: action ?? null });
}
