import { verifyGitHubSignature } from "@/lib/webhook";
import { fetchPullRequestFiles, GitHubApiError } from "@/lib/github";
import { processDiff, type ProcessedDiff } from "@/lib/diff";
import { generateReview } from "@/lib/review";
import { findingCounts } from "@/lib/format";

/**
 * POST /api/webhook — receives GitHub webhook deliveries.
 *
 * Phase 1: verify the delivery, recognise pull_request events, acknowledge.
 * Phase 2: also fetch the PR's files from the GitHub API and process the
 * diff (skip noise, apply budgets), logging a structured summary.
 * Phase 3: generate a validated AI review of the diff (with a heuristic
 * fallback), logging verdict + finding counts. Posting the comment to the
 * PR is Phase 4 — nothing is written back to GitHub yet.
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
    body?: string | null;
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

    // Structured log line (no secrets, no full payload). The head SHA will
    // be our idempotency key in Phase 4 so a redelivered webhook doesn't
    // double-review the same commit.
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

    // Phase 2: fetch + process the diff. Note this runs inline for now so
    // the learning stays simple; a production system would enqueue a job
    // and return immediately, because webhook senders time out and retry
    // slow endpoints (see LEARNING.md, "Sync vs queue").
    const { summary: diffSummary, diff } = await fetchDiff(repository, prNumber);

    // Phase 3: AI review. generateReview never throws — worst case it
    // returns a clearly-labelled heuristic fallback.
    let reviewSummary: ReviewSummary | null = null;
    if (diff) {
      const generated = await generateReview(diff, {
        repository,
        prNumber,
        title: payload.pull_request?.title,
        body: payload.pull_request?.body ?? undefined,
      });
      reviewSummary = {
        verdict: generated.review.verdict,
        findings: findingCounts(generated),
        missingTests: generated.review.missingTests.length,
        source: generated.source,
        ...(generated.model ? { model: generated.model } : {}),
        ...(generated.fallbackReason
          ? { fallbackReason: generated.fallbackReason }
          : {}),
      };
      console.log(
        JSON.stringify({
          msg: "webhook: review generated",
          repository,
          prNumber,
          headSha,
          ...reviewSummary,
        }),
      );
    }

    // 202 Accepted: "received and understood, work will happen async".
    // Even if diff fetching failed, the delivery itself was valid — we
    // acknowledge it rather than making GitHub retry a config problem.
    return Response.json(
      {
        ok: true,
        accepted: true,
        event,
        action,
        repository,
        pullRequest: { number: prNumber, headSha },
        diff: diffSummary,
        review: reviewSummary,
      },
      { status: 202 },
    );
  }

  // Everything else (ping, closed, labelled, other event types): acknowledge
  // with 200 so GitHub doesn't mark the delivery as failed and retry.
  return Response.json({ ok: true, accepted: false, event, action: action ?? null });
}

type ReviewSummary = {
  verdict: string;
  findings: { critical: number; major: number; minor: number; nit: number };
  missingTests: number;
  source: "llm" | "fallback";
  model?: string;
  fallbackReason?: string;
};

type DiffSummary =
  | {
      filesReviewed: number;
      filesSkipped: number;
      skipped: { filename: string; reason: string }[];
      totalPatchChars: number;
      totalAdditions: number;
      totalDeletions: number;
    }
  | { error: string };

/**
 * Fetch the PR's files and process the diff, returning a summary safe to
 * log and return. Never throws: a downstream problem (missing token, API
 * error, rate limit) must not fail the webhook delivery itself.
 */
async function fetchDiff(
  repository: string,
  prNumber: number | null,
): Promise<{ summary: DiffSummary; diff: ProcessedDiff | null }> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.warn(
      "webhook: GITHUB_TOKEN is not configured; skipping diff fetch",
    );
    return {
      summary: { error: "GITHUB_TOKEN not configured; diff not fetched" },
      diff: null,
    };
  }

  const [owner, repo] = repository.split("/");
  if (!owner || !repo || prNumber === null) {
    return {
      summary: { error: "could not determine repository or PR number" },
      diff: null,
    };
  }

  try {
    const files = await fetchPullRequestFiles({ owner, repo, pullNumber: prNumber, token });
    const diff = processDiff(files);

    console.log(
      JSON.stringify({
        msg: "webhook: diff processed",
        repository,
        prNumber,
        filesReviewed: diff.files.length,
        filesSkipped: diff.skipped.length,
        totalPatchChars: diff.totalPatchChars,
        totalAdditions: diff.totalAdditions,
        totalDeletions: diff.totalDeletions,
      }),
    );

    return {
      summary: {
        filesReviewed: diff.files.length,
        filesSkipped: diff.skipped.length,
        skipped: diff.skipped,
        totalPatchChars: diff.totalPatchChars,
        totalAdditions: diff.totalAdditions,
        totalDeletions: diff.totalDeletions,
      },
      diff,
    };
  } catch (error) {
    const message =
      error instanceof GitHubApiError
        ? error.message
        : "unexpected error fetching diff";
    console.error(
      JSON.stringify({ msg: "webhook: diff fetch failed", repository, prNumber, error: message }),
    );
    return { summary: { error: message }, diff: null };
  }
}
