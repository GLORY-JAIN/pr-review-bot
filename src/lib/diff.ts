/**
 * Turning GitHub's PR-files response into a review-ready diff.
 *
 * Phase 3 will send this to an LLM, and LLM calls cost money per token —
 * so this module's real job is *budgeting*: decide which files are worth
 * reviewing, skip noise (lockfiles, generated code, binaries), and cap how
 * many characters we ever hand downstream. All pure functions: same input,
 * same output, no I/O — which makes them trivial to unit-test.
 */

/** One file entry as returned by GET /repos/{owner}/{repo}/pulls/{n}/files. */
export type PullRequestFile = {
  filename: string;
  status: string; // "added" | "modified" | "removed" | "renamed" | ...
  additions: number;
  deletions: number;
  changes?: number;
  /**
   * Unified-diff text for this file. GitHub omits it for binary files and
   * for patches that are too large — a missing patch is information, not
   * an error.
   */
  patch?: string;
  previous_filename?: string;
};

export type ReviewFile = {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  /** True if the patch was cut to fit a budget (marker appended). */
  truncated: boolean;
  /** Patch length before any truncation. */
  originalPatchChars: number;
};

export type SkippedFile = {
  filename: string;
  reason: string;
};

export type ProcessedDiff = {
  files: ReviewFile[];
  skipped: SkippedFile[];
  /** Total characters of patch text across reviewed files (post-truncation). */
  totalPatchChars: number;
  totalAdditions: number;
  totalDeletions: number;
};

export type DiffBudgets = {
  /** Max patch characters for any single file. */
  maxCharsPerFile: number;
  /** Max patch characters across the whole PR. */
  maxTotalChars: number;
};

export const DEFAULT_BUDGETS: DiffBudgets = {
  // ~8k chars ≈ 2k tokens for one file; ~60k chars ≈ 15k tokens per PR.
  // Generous for a student project, bounded enough to control LLM cost.
  maxCharsPerFile: 8_000,
  maxTotalChars: 60_000,
};

const LOCKFILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "composer.lock",
  "Gemfile.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "go.sum",
]);

const GENERATED_DIRS = ["dist/", "build/", "node_modules/", "vendor/", ".next/"];

/** Why a file is not worth an LLM's attention, or null if it is. */
export function skipReasonFor(file: PullRequestFile): string | null {
  const basename = file.filename.split("/").pop() ?? file.filename;

  if (LOCKFILES.has(basename)) {
    return "lockfile (generated, no review value)";
  }
  if (GENERATED_DIRS.some((dir) => file.filename.includes(dir))) {
    return "generated/build output";
  }
  if (/\.min\.(js|css)$/.test(basename) || basename.endsWith(".map")) {
    return "minified/generated asset";
  }
  if (!file.patch) {
    // Binary files (images, fonts, archives) and oversized patches come
    // back from GitHub with no patch text at all.
    return "binary file or patch unavailable";
  }
  return null;
}

function truncatePatch(patch: string, budget: number): string {
  if (patch.length <= budget) return patch;
  const marker = `\n... [truncated by pr-review-bot: patch was ${patch.length} chars, budget ${budget}]`;
  const keep = Math.max(0, budget - marker.length);
  return patch.slice(0, keep) + marker;
}

/**
 * Build the review-ready diff: filter noise, apply per-file and total
 * character budgets, and record every skip with its reason (so the final
 * review can honestly say what it did and didn't look at).
 */
export function processDiff(
  files: PullRequestFile[],
  budgets: DiffBudgets = DEFAULT_BUDGETS,
): ProcessedDiff {
  const reviewed: ReviewFile[] = [];
  const skipped: SkippedFile[] = [];
  let totalPatchChars = 0;
  let totalAdditions = 0;
  let totalDeletions = 0;

  for (const file of files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;

    const reason = skipReasonFor(file);
    if (reason) {
      skipped.push({ filename: file.filename, reason });
      continue;
    }

    const remaining = budgets.maxTotalChars - totalPatchChars;
    if (remaining <= 0) {
      skipped.push({
        filename: file.filename,
        reason: "total diff budget exceeded",
      });
      continue;
    }

    const patch = file.patch as string; // skipReasonFor guarantees presence
    const budget = Math.min(budgets.maxCharsPerFile, remaining);
    const finalPatch = truncatePatch(patch, budget);

    reviewed.push({
      filename: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: finalPatch,
      truncated: finalPatch.length < patch.length,
      originalPatchChars: patch.length,
    });
    totalPatchChars += finalPatch.length;
  }

  return {
    files: reviewed,
    skipped,
    totalPatchChars,
    totalAdditions,
    totalDeletions,
  };
}
