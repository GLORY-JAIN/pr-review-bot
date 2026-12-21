import { describe, expect, it } from "vitest";
import {
  buildCommentBody,
  buildMarker,
  capCommentLength,
  decideCommentAction,
  GITHUB_COMMENT_LIMIT,
  isPostablePullRequest,
  MAX_COMMENT_CHARS,
  parseMarker,
  type ReviewIdentity,
} from "./comment";

const identity: ReviewIdentity = {
  owner: "GLORY-JAIN",
  repo: "pr-review-bot",
  prNumber: 12,
  headSha: "abc1234def5678abc1234def5678abc1234def56",
};

function commentWithMarker(id: number, overrides: Partial<ReviewIdentity> = {}) {
  return {
    id,
    body: `${buildMarker({ ...identity, ...overrides })}\n\n## 🤖 PR Review Bot\nold review`,
  };
}

describe("marker embed/parse", () => {
  it("round-trips identity through build + parse", () => {
    expect(parseMarker(buildMarker(identity))).toEqual(identity);
  });

  it("finds the marker inside a full comment body", () => {
    const body = buildCommentBody("## review", identity);
    expect(parseMarker(body)).toEqual(identity);
    // Marker is an HTML comment: invisible when rendered.
    expect(body.startsWith("<!--")).toBe(true);
  });

  it("returns null when there is no marker", () => {
    expect(parseMarker("just a normal comment")).toBeNull();
    expect(parseMarker("<!-- some other bot -->")).toBeNull();
  });
});

describe("decideCommentAction", () => {
  it("creates when no bot comment exists", () => {
    expect(decideCommentAction([], identity)).toEqual({ action: "create" });
    expect(
      decideCommentAction([{ id: 1, body: "human comment" }], identity),
    ).toEqual({ action: "create" });
  });

  it("skips when the same head SHA was already reviewed (duplicate delivery)", () => {
    const decision = decideCommentAction([commentWithMarker(42)], identity);
    expect(decision.action).toBe("skip");
    if (decision.action === "skip") expect(decision.commentId).toBe(42);
  });

  it("updates in place when the marker has an older SHA (new commits pushed)", () => {
    const decision = decideCommentAction(
      [commentWithMarker(42, { headSha: "0000111122223333444455556666777788889999" })],
      identity,
    );
    expect(decision).toEqual({
      action: "update",
      commentId: 42,
      previousSha: "0000111122223333444455556666777788889999",
    });
  });

  it("ignores markers for a different PR or repo", () => {
    const existing = [
      commentWithMarker(1, { prNumber: 99 }),
      commentWithMarker(2, { repo: "other-repo" }),
      commentWithMarker(3, { owner: "someone-else" }),
    ];
    expect(decideCommentAction(existing, identity)).toEqual({ action: "create" });
  });

  it("prefers skip over update if both same-SHA and older markers exist", () => {
    const existing = [
      commentWithMarker(1, { headSha: "0000111122223333444455556666777788889999" }),
      commentWithMarker(2),
    ];
    const decision = decideCommentAction(existing, identity);
    expect(decision.action).toBe("skip");
  });

  it("updates the most recent bot comment when several older ones exist", () => {
    const existing = [
      commentWithMarker(1, { headSha: "1111111122223333444455556666777788889999" }),
      commentWithMarker(2, { headSha: "2222222233334444555566667777888899990000" }),
    ];
    const decision = decideCommentAction(existing, identity);
    expect(decision).toMatchObject({ action: "update", commentId: 2 });
  });
});

describe("comment length capping", () => {
  it("leaves short markdown untouched", () => {
    expect(capCommentLength("short review")).toBe("short review");
  });

  it("caps oversized markdown under the limit with a visible note", () => {
    const huge = "x".repeat(GITHUB_COMMENT_LIMIT * 2);
    const capped = capCommentLength(huge);
    expect(capped.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
    expect(capped).toContain("truncated by pr-review-bot");
  });

  it("buildCommentBody stays under GitHub's limit and keeps the marker", () => {
    const body = buildCommentBody("y".repeat(200_000), identity, { updated: true });
    expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_CHARS);
    expect(body.length).toBeLessThan(GITHUB_COMMENT_LIMIT);
    expect(parseMarker(body)).toEqual(identity);
    expect(body).toContain(`Updated for commit \`${identity.headSha.slice(0, 7)}\``);
  });

  it("omits the updated footer on first creation", () => {
    expect(buildCommentBody("review", identity)).not.toContain("Updated for commit");
  });
});

describe("closed-PR guard", () => {
  it("allows open PRs", () => {
    expect(isPostablePullRequest({ state: "open", merged: false })).toBe(true);
    expect(isPostablePullRequest({})).toBe(true);
  });

  it("blocks closed and merged PRs", () => {
    expect(isPostablePullRequest({ state: "closed", merged: false })).toBe(false);
    expect(isPostablePullRequest({ state: "closed", merged: true })).toBe(false);
    expect(isPostablePullRequest({ state: "open", merged: true })).toBe(false);
  });
});
