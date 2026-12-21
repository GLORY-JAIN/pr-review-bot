import { verifyGitHubSignature } from "@/lib/webhook";
import {
  createIssueComment,
  fetchPullRequestFiles,
  GitHubApiError,
  listIssueComments,
  updateIssueComment,
} from "@/lib/github";
import { processDiff, type ProcessedDiff } from "@/lib/diff";
import { generateReview, type GeneratedReview } from "@/lib/review";
import { findingCounts, formatReviewMarkdown } from "@/lib/format";
import {
  buildCommentBody,
  decideCommentAction,
  isPostablePullRequest,
} from "@/lib/comment";
import {
  decideExistingReview,
  findExistingReview,
  saveReview,
  viewToGenerated,
  type ReviewView,
} from "@/lib/reviews-repo";

/**
 * POST /api/webhook — receives GitHub webhook deliveries.
 *
 * Phase 1: verify the delivery, recognise pull_request events, acknowledge.
 * Phase 2: also fetch the PR's files from the GitHub API and process the
 * diff (skip noise, apply budgets), logging a structured summary.
 * Phase 3: generate a validated AI review of the diff (with a heuristic
 * fallback), logging verdict + finding counts.
 * Phase 4: post the review as ONE living comment on the PR, idempotently
 * — a hidden marker keyed by head SHA means duplicate webhook deliveries
 * skip, and new commits update the same comment instead of spamming.
 * Phase 5: persist every review to Postgres (when DATABASE_URL is set)
 * and check the DB BEFORE fetching the diff / calling the LLM, so a
 * redelivered webhook for an already-reviewed commit costs nothing.
 * The Phase 4 marker remains the posting guard.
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
    state?: string;
    merged?: boolean;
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

    // Phase 5: DB idempotency check first — before the diff fetch and
    // the LLM call, the two expensive steps. Without DATABASE_URL this
    // returns null and behaviour is exactly Phase 4.
    const [repoOwner, repoName] = repository.split("/");
    const identity =
      repoOwner && repoName && prNumber !== null && headSha
        ? { repoOwner, repoName, prNumber, headSha }
        : null;
    const existing = identity ? await findExistingReview(identity) : null;
    const existingDecision = decideExistingReview(existing);

    if (existingDecision.action === "skip-duplicate") {
      const stored = existingDecision.existing;
      console.log(
        JSON.stringify({
          msg: "webhook: duplicate delivery; review already stored, skipping",
          repository,
          prNumber,
          headSha,
        }),
      );
      return Response.json(
        {
          ok: true,
          accepted: true,
          duplicate: true,
          event,
          action,
          repository,
          pullRequest: { number: prNumber, headSha },
          diff: null,
          review: reviewSummaryFromView(stored),
          comment: {
            action: "skipped",
            reason: "already reviewed this commit (stored review)",
            ...(stored.commentUrl ? { url: stored.commentUrl } : {}),
          },
          persisted: { saved: true, id: stored.id },
        },
        { status: 202 },
      );
    }

    // Phase 2: fetch + process the diff. Note this runs inline for now so
    // the learning stays simple; a production system would enqueue a job
    // and return immediately, because webhook senders time out and retry
    // slow endpoints (see LEARNING.md, "Sync vs queue").
    // A stored review whose comment posting failed last time is re-posted
    // from the database — no diff fetch, no second LLM bill.
    const repostStored =
      existingDecision.action === "repost-stored"
        ? existingDecision.existing
        : null;

    const { summary: diffSummary, diff } = repostStored
      ? { summary: { error: "diff not fetched; re-posting stored review" } as DiffSummary, diff: null }
      : await fetchDiff(repository, prNumber);

    // Phase 3: AI review. generateReview never throws — worst case it
    // returns a clearly-labelled heuristic fallback.
    let reviewSummary: ReviewSummary | null = null;
    let generatedReview: GeneratedReview | null = null;
    if (repostStored) {
      generatedReview = viewToGenerated(repostStored);
      reviewSummary = reviewSummaryFromView(repostStored);
    } else if (diff) {
      const generated = await generateReview(diff, {
        repository,
        prNumber,
        title: payload.pull_request?.title,
        body: payload.pull_request?.body ?? undefined,
      });
      generatedReview = generated;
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

    // Phase 4: post/update/skip the review comment. postReviewComment
    // never throws — a posting failure (missing write permission, rate
    // limit, closed PR) is logged and reported, but the delivery is
    // still acknowledged so GitHub doesn't retry a config problem.
    const commentSummary = await postReviewComment({
      repository,
      prNumber,
      headSha,
      generated: generatedReview,
      pullRequest: payload.pull_request ?? {},
    });
    console.log(
      JSON.stringify({
        msg: "webhook: review comment",
        repository,
        prNumber,
        headSha,
        ...commentSummary,
      }),
    );

    // Phase 5: persist the review + what posting did. saveReview never
    // throws and no-ops without DATABASE_URL.
    let persisted: { saved: boolean; id?: string } = { saved: false };
    if (identity && generatedReview) {
      const saved = await saveReview({
        ...identity,
        prTitle: payload.pull_request?.title ?? "(no title)",
        generated: generatedReview,
        commentAction: commentSummary.action,
        commentUrl: commentSummary.url ?? null,
      });
      persisted = saved ? { saved: true, id: saved.id } : { saved: false };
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
        comment: commentSummary,
        persisted,
      },
      { status: 202 },
    );
  }

  // Everything else (ping, closed, labelled, other event types): acknowledge
  // with 200 so GitHub doesn't mark the delivery as failed and retry.
  return Response.json({ ok: true, accepted: false, event, action: action ?? null });
}

function reviewSummaryFromView(view: ReviewView): ReviewSummary {
  return {
    verdict: view.verdict,
    findings: view.counts,
    missingTests: view.missingTests.length,
    source: view.source,
    ...(view.model ? { model: view.model } : {}),
  };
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

type CommentSummary = {
  action: "created" | "updated" | "skipped" | "failed";
  url?: string;
  reason?: string;
};

/**
 * Post the review as one living, idempotent PR comment. Never throws.
 *
 * Decision flow (see src/lib/comment.ts): list existing comments, look
 * for our hidden marker — same head SHA means this exact commit was
 * already reviewed (duplicate delivery) so skip; an older marker means
 * update that comment in place; no marker means create. Both LLM and
 * clearly-labelled fallback reviews are posted; a review that never
 * generated (diff unavailable) posts nothing.
 */
async function postReviewComment(args: {
  repository: string;
  prNumber: number | null;
  headSha: string | null;
  generated: GeneratedReview | null;
  pullRequest: { state?: string; merged?: boolean };
}): Promise<CommentSummary> {
  const { repository, prNumber, headSha, generated, pullRequest } = args;

  if (!isPostablePullRequest(pullRequest)) {
    return { action: "skipped", reason: "pull request is closed or merged" };
  }
  if (!generated) {
    return { action: "failed", reason: "no review generated; nothing to post" };
  }
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.warn("webhook: GITHUB_TOKEN is not configured; cannot post review comment");
    return { action: "failed", reason: "GITHUB_TOKEN not configured" };
  }
  const [owner, repo] = repository.split("/");
  if (!owner || !repo || prNumber === null || !headSha) {
    return {
      action: "failed",
      reason: "could not determine repository, PR number, or head SHA",
    };
  }

  const identity = { owner, repo, prNumber, headSha };
  try {
    const existing = await listIssueComments({
      owner,
      repo,
      issueNumber: prNumber,
      token,
    });
    const decision = decideCommentAction(
      existing.map((c) => ({ id: c.id, body: c.body, htmlUrl: c.html_url })),
      identity,
    );

    if (decision.action === "skip") {
      const url = existing.find((c) => c.id === decision.commentId)?.html_url;
      return { action: "skipped", reason: decision.reason, ...(url ? { url } : {}) };
    }

    const markdown = formatReviewMarkdown(generated);
    if (decision.action === "update") {
      const updated = await updateIssueComment({
        owner,
        repo,
        commentId: decision.commentId,
        body: buildCommentBody(markdown, identity, { updated: true }),
        token,
      });
      return { action: "updated", url: updated.html_url };
    }

    const created = await createIssueComment({
      owner,
      repo,
      issueNumber: prNumber,
      body: buildCommentBody(markdown, identity),
      token,
    });
    return { action: "created", url: created.html_url };
  } catch (error) {
    const message =
      error instanceof GitHubApiError
        ? error.message
        : "unexpected error posting review comment";
    console.error(
      JSON.stringify({
        msg: "webhook: posting review comment failed",
        repository,
        prNumber,
        error: message,
      }),
    );
    return { action: "failed", reason: message };
  }
}
