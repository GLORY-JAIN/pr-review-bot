/**
 * Idempotent review-comment logic (Phase 4) — pure functions, no I/O.
 *
 * The problem: GitHub webhook delivery is AT-LEAST-ONCE. The same
 * `pull_request` event can arrive twice (GitHub retries slow/failed
 * deliveries, and humans can redeliver from the settings UI). Without
 * protection, every redelivery would post another review comment and
 * spam the PR.
 *
 * The Phase 4 solution, before we have a database (Phase 5): embed a
 * hidden HTML marker in the comment we post, e.g.
 *
 *   <!-- pr-review-bot:GLORY-JAIN/pr-review-bot#12@abc123... -->
 *
 * Before posting, list the PR's comments and look for our marker:
 *   - marker with the SAME head SHA  -> already reviewed this exact
 *     commit; skip (this is the duplicate-delivery case).
 *   - marker with an OLDER head SHA  -> the PR got new commits; update
 *     that one comment in place so the PR always has ONE living review.
 *   - no marker                      -> first review; create a comment.
 *
 * The marker is invisible in rendered markdown but present in the raw
 * body the API returns, which is exactly what we need. Trade-offs and
 * the history-loss caveat are covered in LEARNING.md (Phase 4).
 */

/** GitHub's hard limit for an issue/PR comment body, in characters. */
export const GITHUB_COMMENT_LIMIT = 65_536;

/**
 * Our self-imposed cap, safely under GitHub's limit, leaving room for
 * the marker and truncation note we add around the review markdown.
 */
export const MAX_COMMENT_CHARS = 65_000;

export type ReviewIdentity = {
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
};

/** The minimal comment shape the decision logic needs. */
export type ExistingComment = {
  id: number;
  body: string;
  htmlUrl?: string;
};

export type ParsedMarker = {
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
};

// Marker format: <!-- pr-review-bot:owner/repo#123@<sha> -->
// Owner/repo allow word chars, dots and dashes (GitHub's naming rules);
// the SHA is hex (full 40-char in practice, but accept shorter so tests
// and short SHAs still parse).
const MARKER_PATTERN =
  /<!--\s*pr-review-bot:([\w.-]+)\/([\w.-]+)#(\d+)@([0-9a-fA-F]+)\s*-->/;

export function buildMarker(identity: ReviewIdentity): string {
  return `<!-- pr-review-bot:${identity.owner}/${identity.repo}#${identity.prNumber}@${identity.headSha} -->`;
}

/** Find and parse our marker in a comment body, or null if absent. */
export function parseMarker(body: string): ParsedMarker | null {
  const match = MARKER_PATTERN.exec(body);
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2],
    prNumber: Number(match[3]),
    headSha: match[4],
  };
}

export type CommentDecision =
  | { action: "create" }
  | { action: "update"; commentId: number; previousSha: string }
  | { action: "skip"; commentId: number; reason: string };

/**
 * Decide create vs update vs skip from the PR's existing comments.
 *
 * Only markers for THIS owner/repo/PR count — a marker copied into a
 * different PR (or a quoted comment) must not suppress a real review.
 * Note the residual trust limit: anyone who can comment could paste a
 * fake marker for this PR and trick us into skipping/updating. Phase 5's
 * database (recording comment IDs we created) closes that hole; for a
 * bot running on your own repos the risk is acceptable and documented.
 */
export function decideCommentAction(
  existing: ExistingComment[],
  identity: ReviewIdentity,
): CommentDecision {
  const ours = existing
    .map((comment) => ({ comment, marker: parseMarker(comment.body) }))
    .filter(
      (entry): entry is { comment: ExistingComment; marker: ParsedMarker } =>
        entry.marker !== null &&
        entry.marker.owner === identity.owner &&
        entry.marker.repo === identity.repo &&
        entry.marker.prNumber === identity.prNumber,
    );

  if (ours.length === 0) return { action: "create" };

  // Same head SHA already reviewed -> duplicate delivery; do nothing.
  const sameSha = ours.find(
    (entry) =>
      entry.marker.headSha.toLowerCase() === identity.headSha.toLowerCase(),
  );
  if (sameSha) {
    return {
      action: "skip",
      commentId: sameSha.comment.id,
      reason: `already reviewed commit ${identity.headSha.slice(0, 7)}`,
    };
  }

  // Older review exists -> update the most recent one in place. The API
  // returns comments chronologically, so the last match is the newest.
  const latest = ours[ours.length - 1];
  return {
    action: "update",
    commentId: latest.comment.id,
    previousSha: latest.marker.headSha,
  };
}

/**
 * Cap markdown under GitHub's comment limit. Truncation keeps the head
 * of the review (verdict + summary + first findings are the valuable
 * part) and appends a visible note so readers know it was cut.
 */
export function capCommentLength(
  markdown: string,
  maxChars: number = MAX_COMMENT_CHARS,
): string {
  if (markdown.length <= maxChars) return markdown;
  const note =
    "\n\n---\n_Review truncated by pr-review-bot to fit GitHub's comment size limit._";
  return markdown.slice(0, Math.max(0, maxChars - note.length)) + note;
}

/**
 * Assemble the final comment body: hidden marker first (so it survives
 * truncation of the review below it), then the review markdown, then an
 * "updated for <sha>" footer when this replaces an older review.
 * The whole body is capped under GitHub's limit.
 */
export function buildCommentBody(
  reviewMarkdown: string,
  identity: ReviewIdentity,
  options: { updated?: boolean; maxChars?: number } = {},
): string {
  const marker = buildMarker(identity);
  const footer = options.updated
    ? `\n\n_Updated for commit \`${identity.headSha.slice(0, 7)}\` by pr-review-bot._`
    : "";
  const overhead = marker.length + 2 + footer.length; // marker + blank line
  const capped = capCommentLength(
    reviewMarkdown,
    (options.maxChars ?? MAX_COMMENT_CHARS) - overhead,
  );
  return `${marker}\n\n${capped}${footer}`;
}

/**
 * Safety rail: never post a review on a closed or merged PR. The
 * webhook only triggers on opened/synchronize/reopened, but a PR can
 * close between the event and our (slow, LLM-bound) handler finishing,
 * and payload state is cheap to check.
 */
export function isPostablePullRequest(pr: {
  state?: string;
  merged?: boolean;
}): boolean {
  if (pr.merged) return false;
  if (pr.state && pr.state !== "open") return false;
  return true;
}
