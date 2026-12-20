import { describe, expect, it } from "vitest";
import { processDiff, type PullRequestFile } from "./diff";

function file(overrides: Partial<PullRequestFile>): PullRequestFile {
  return {
    filename: "src/app.ts",
    status: "modified",
    additions: 10,
    deletions: 2,
    patch: "@@ -1 +1 @@\n-old\n+new",
    ...overrides,
  };
}

describe("processDiff", () => {
  it("keeps a normal file with its patch and counts", () => {
    const result = processDiff([file({})]);
    expect(result.files).toHaveLength(1);
    expect(result.skipped).toHaveLength(0);
    expect(result.files[0].truncated).toBe(false);
    expect(result.totalAdditions).toBe(10);
    expect(result.totalDeletions).toBe(2);
    expect(result.totalPatchChars).toBe(result.files[0].patch.length);
  });

  it("skips binary files (no patch) with a recorded reason", () => {
    const result = processDiff([
      file({ filename: "public/logo.png", patch: undefined }),
    ]);
    expect(result.files).toHaveLength(0);
    expect(result.skipped).toEqual([
      { filename: "public/logo.png", reason: "binary file or patch unavailable" },
    ]);
  });

  it("skips lockfiles and generated output", () => {
    const result = processDiff([
      file({ filename: "package-lock.json", patch: "+lots" }),
      file({ filename: "dist/bundle.js", patch: "+lots" }),
      file({ filename: "src/app.min.js", patch: "+lots" }),
      file({ filename: "src/real.ts" }),
    ]);
    expect(result.files.map((f) => f.filename)).toEqual(["src/real.ts"]);
    expect(result.skipped).toHaveLength(3);
    expect(result.skipped[0].reason).toContain("lockfile");
  });

  it("truncates a patch that exceeds the per-file budget, with a marker", () => {
    const bigPatch = "+".repeat(5_000);
    const result = processDiff([file({ patch: bigPatch })], {
      maxCharsPerFile: 1_000,
      maxTotalChars: 60_000,
    });
    const reviewed = result.files[0];
    expect(reviewed.truncated).toBe(true);
    expect(reviewed.originalPatchChars).toBe(5_000);
    expect(reviewed.patch.length).toBeLessThanOrEqual(1_000);
    expect(reviewed.patch).toContain("[truncated by pr-review-bot");
  });

  it("enforces the total budget across files", () => {
    const patch = "+".repeat(600);
    const result = processDiff(
      [
        file({ filename: "a.ts", patch }),
        file({ filename: "b.ts", patch }),
        file({ filename: "c.ts", patch }),
      ],
      { maxCharsPerFile: 10_000, maxTotalChars: 1_000 },
    );
    // a.ts fits fully (600), b.ts is truncated to the remaining 400,
    // c.ts gets nothing and is skipped with a reason.
    expect(result.files.map((f) => f.filename)).toEqual(["a.ts", "b.ts"]);
    expect(result.files[1].truncated).toBe(true);
    expect(result.totalPatchChars).toBeLessThanOrEqual(1_000);
    expect(result.skipped).toEqual([
      { filename: "c.ts", reason: "total diff budget exceeded" },
    ]);
  });

  it("still counts additions/deletions for skipped files", () => {
    const result = processDiff([
      file({ filename: "yarn.lock", additions: 500, deletions: 100, patch: "+x" }),
    ]);
    expect(result.totalAdditions).toBe(500);
    expect(result.totalDeletions).toBe(100);
  });
});
