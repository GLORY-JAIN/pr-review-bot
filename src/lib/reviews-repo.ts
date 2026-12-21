import { z } from "zod";
import { getDb } from "./db";
import { DEMO_REVIEWS, getDemoReview } from "./demo-data";
import { findingCounts } from "./format";
import type { GeneratedReview } from "./review";
import {
  findingSchema,
  verdictSchema,
  type Finding,
  type Severity,
  type Verdict,
} from "./review-schema";

/**
 * Repository layer for review history (Phase 5).
 *
 * Everything database-shaped lives here so the webhook and dashboard
 * never touch Prisma directly. Three design rules:
 *
 * 1. Graceful absence. With no DATABASE_URL (or a DB error), reads
 *    return empty/demo results and writes no-op — persistence is an
 *    enhancement, never a reason to fail a webhook or blank a page.
 * 2. Pure mapping at the edges. review -> row and row -> view-model are
 *    plain functions, unit-tested without a database.
 * 3. Minimal client interface. DbClient describes only the Prisma
 *    methods we use, so typecheck/build work before `prisma generate`
 *    and tests can inject a fake client.
 */

export type CommentAction = "created" | "updated" | "skipped" | "failed";

/** What the dashboard renders. Dates are Date objects; JSON is parsed. */
export type ReviewView = {
  id: string;
  isDemo?: boolean;
  repoOwner: string;
  repoName: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  summary: string;
  verdict: Verdict;
  source: "llm" | "fallback";
  model?: string;
  findings: Finding[];
  missingTests: string[];
  positives: string[];
  counts: Record<Severity, number>;
  commentAction: CommentAction;
  commentUrl: string | null;
  createdAt: Date;
};

/** The shape stored in Postgres (matches prisma/schema.prisma). */
export type ReviewRow = {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  repoOwner: string;
  repoName: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  summary: string;
  verdict: string;
  source: string;
  model: string | null;
  findings: unknown;
  missingTests: unknown;
  positives: unknown;
  criticalCount: number;
  majorCount: number;
  minorCount: number;
  nitCount: number;
  commentAction: string;
  commentUrl: string | null;
};

type ReviewRowWrite = Omit<ReviewRow, "id" | "createdAt" | "updatedAt">;

/** Only the Prisma surface we use — injectable in tests. */
export interface DbClient {
  review: {
    upsert(args: {
      where: {
        repoOwner_repoName_prNumber_headSha: {
          repoOwner: string;
          repoName: string;
          prNumber: number;
          headSha: string;
        };
      };
      create: ReviewRowWrite;
      update: Partial<ReviewRowWrite>;
    }): Promise<ReviewRow>;
    findUnique(args: {
      where:
        | { id: string }
        | {
            repoOwner_repoName_prNumber_headSha: {
              repoOwner: string;
              repoName: string;
              prNumber: number;
              headSha: string;
            };
          };
    }): Promise<ReviewRow | null>;
    findMany(args: {
      where?: Record<string, unknown>;
      orderBy?: Record<string, unknown>;
      skip?: number;
      take?: number;
    }): Promise<ReviewRow[]>;
    count(args?: { where?: Record<string, unknown> }): Promise<number>;
    groupBy(args: {
      by: string[];
      _count: { _all: boolean };
    }): Promise<Array<Record<string, unknown> & { _count: { _all: number } }>>;
    aggregate(args: {
      _sum: Record<string, boolean>;
    }): Promise<{ _sum: Record<string, number | null> }>;
  };
}

// ---------------------------------------------------------------------------
// Pure mapping
// ---------------------------------------------------------------------------

export type SaveReviewInput = {
  repoOwner: string;
  repoName: string;
  prNumber: number;
  prTitle: string;
  headSha: string;
  generated: GeneratedReview;
  commentAction: CommentAction;
  commentUrl?: string | null;
};

/** Generated review + PR identity -> database row. Pure. */
export function toReviewRow(input: SaveReviewInput): ReviewRowWrite {
  const { review } = input.generated;
  const counts = findingCounts(input.generated);
  return {
    repoOwner: input.repoOwner,
    repoName: input.repoName,
    prNumber: input.prNumber,
    prTitle: input.prTitle.slice(0, 500),
    headSha: input.headSha,
    summary: review.summary,
    verdict: review.verdict,
    source: input.generated.source,
    model: input.generated.model ?? null,
    findings: review.findings,
    missingTests: review.missingTests,
    positives: review.positives,
    criticalCount: counts.critical,
    majorCount: counts.major,
    minorCount: counts.minor,
    nitCount: counts.nit,
    commentAction: input.commentAction,
    commentUrl: input.commentUrl ?? null,
  };
}

const stringArray = z.array(z.string()).catch([]);
const findingsArray = z.array(findingSchema).catch([]);

/**
 * Database row -> view model. Pure and defensive: JSON columns are
 * re-validated with the Phase 3 schemas, so a hand-edited or legacy row
 * degrades to empty arrays instead of crashing the dashboard.
 */
export function rowToView(row: ReviewRow): ReviewView {
  const verdict = verdictSchema.catch("comment").parse(row.verdict);
  return {
    id: row.id,
    repoOwner: row.repoOwner,
    repoName: row.repoName,
    prNumber: row.prNumber,
    prTitle: row.prTitle,
    headSha: row.headSha,
    summary: row.summary,
    verdict,
    source: row.source === "llm" ? "llm" : "fallback",
    ...(row.model ? { model: row.model } : {}),
    findings: findingsArray.parse(row.findings),
    missingTests: stringArray.parse(row.missingTests),
    positives: stringArray.parse(row.positives),
    counts: {
      critical: row.criticalCount,
      major: row.majorCount,
      minor: row.minorCount,
      nit: row.nitCount,
    },
    commentAction: (["created", "updated", "skipped", "failed"].includes(
      row.commentAction,
    )
      ? row.commentAction
      : "failed") as CommentAction,
    commentUrl: row.commentUrl,
    createdAt: new Date(row.createdAt),
  };
}

/** Rebuild a GeneratedReview from a stored view (re-post without re-paying the LLM). */
export function viewToGenerated(view: ReviewView): GeneratedReview {
  return {
    review: {
      summary: view.summary,
      verdict: view.verdict,
      findings: view.findings,
      missingTests: view.missingTests,
      positives: view.positives,
    },
    source: view.source,
    ...(view.model ? { model: view.model } : {}),
    ...(view.source === "fallback"
      ? { fallbackReason: "stored fallback review" }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

export type ReviewStats = {
  total: number;
  byVerdict: Record<Verdict, number>;
  bySource: { llm: number; fallback: number };
  findingsBySeverity: Record<Severity, number>;
};

export const EMPTY_STATS: ReviewStats = {
  total: 0,
  byVerdict: { approve: 0, comment: 0, request_changes: 0 },
  bySource: { llm: 0, fallback: 0 },
  findingsBySeverity: { critical: 0, major: 0, minor: 0, nit: 0 },
};

/** Aggregate stats from view models. Pure — used for demo mode + tests. */
export function computeStats(views: ReviewView[]): ReviewStats {
  const stats: ReviewStats = {
    total: views.length,
    byVerdict: { approve: 0, comment: 0, request_changes: 0 },
    bySource: { llm: 0, fallback: 0 },
    findingsBySeverity: { critical: 0, major: 0, minor: 0, nit: 0 },
  };
  for (const v of views) {
    stats.byVerdict[v.verdict] += 1;
    stats.bySource[v.source] += 1;
    for (const sev of ["critical", "major", "minor", "nit"] as Severity[]) {
      stats.findingsBySeverity[sev] += v.counts[sev];
    }
  }
  return stats;
}

// ---------------------------------------------------------------------------
// Idempotency decision (pure)
// ---------------------------------------------------------------------------

export type ExistingReviewDecision =
  | { action: "proceed" }
  | { action: "skip-duplicate"; existing: ReviewView }
  | { action: "repost-stored"; existing: ReviewView };

/**
 * What to do when a webhook arrives for a commit we may already have
 * reviewed. This is the Phase 5 fix for Phase 4's known inefficiency:
 * the check happens BEFORE the diff fetch and LLM call.
 *
 * - No stored review -> proceed normally.
 * - Stored, comment posted -> duplicate delivery; skip everything.
 * - Stored, but posting failed last time -> re-post the stored review
 *   (no new LLM call) so a transient GitHub error doesn't lose the review.
 */
export function decideExistingReview(
  existing: ReviewView | null,
): ExistingReviewDecision {
  if (!existing) return { action: "proceed" };
  if (existing.commentAction === "failed") {
    return { action: "repost-stored", existing };
  }
  return { action: "skip-duplicate", existing };
}

// ---------------------------------------------------------------------------
// Repository functions (graceful without a database)
// ---------------------------------------------------------------------------

async function resolveClient(client?: DbClient | null): Promise<DbClient | null> {
  return client !== undefined ? client : getDb();
}

/**
 * Persist a review, upserting on the unique (repo, PR, headSha) key so
 * a redelivery updates the same row instead of duplicating it.
 * Returns the saved view, or null when no DB / on error. Never throws.
 */
export async function saveReview(
  input: SaveReviewInput,
  client?: DbClient | null,
): Promise<ReviewView | null> {
  const db = await resolveClient(client);
  if (!db) {
    console.log(
      JSON.stringify({
        msg: "db: DATABASE_URL not configured; review not persisted",
        repository: `${input.repoOwner}/${input.repoName}`,
        prNumber: input.prNumber,
      }),
    );
    return null;
  }
  try {
    const row = toReviewRow(input);
    const saved = await db.review.upsert({
      where: {
        repoOwner_repoName_prNumber_headSha: {
          repoOwner: input.repoOwner,
          repoName: input.repoName,
          prNumber: input.prNumber,
          headSha: input.headSha,
        },
      },
      create: row,
      update: row,
    });
    return rowToView(saved);
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: "db: failed to persist review",
        repository: `${input.repoOwner}/${input.repoName}`,
        prNumber: input.prNumber,
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return null;
  }
}

/** Look up a stored review by its idempotency key. Null when absent/no DB. */
export async function findExistingReview(
  key: { repoOwner: string; repoName: string; prNumber: number; headSha: string },
  client?: DbClient | null,
): Promise<ReviewView | null> {
  const db = await resolveClient(client);
  if (!db) return null;
  try {
    const row = await db.review.findUnique({
      where: { repoOwner_repoName_prNumber_headSha: key },
    });
    return row ? rowToView(row) : null;
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: "db: existing-review lookup failed; proceeding without it",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return null;
  }
}

export type ListReviewsOptions = {
  page?: number;
  pageSize?: number;
  repoOwner?: string;
  repoName?: string;
  verdict?: Verdict;
};

export async function listReviews(
  options: ListReviewsOptions = {},
  client?: DbClient | null,
): Promise<{ reviews: ReviewView[]; total: number }> {
  const db = await resolveClient(client);
  if (!db) return { reviews: [], total: 0 };
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 20));
  const where: Record<string, unknown> = {
    ...(options.repoOwner ? { repoOwner: options.repoOwner } : {}),
    ...(options.repoName ? { repoName: options.repoName } : {}),
    ...(options.verdict ? { verdict: options.verdict } : {}),
  };
  try {
    const [rows, total] = await Promise.all([
      db.review.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.review.count({ where }),
    ]);
    return { reviews: rows.map(rowToView), total };
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: "db: listReviews failed",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return { reviews: [], total: 0 };
  }
}

export async function getReviewById(
  id: string,
  client?: DbClient | null,
): Promise<ReviewView | null> {
  const db = await resolveClient(client);
  if (!db) return getDemoReview(id);
  try {
    const row = await db.review.findUnique({ where: { id } });
    return row ? rowToView(row) : null;
  } catch {
    return null;
  }
}

export async function getReviewStats(
  client?: DbClient | null,
): Promise<ReviewStats> {
  const db = await resolveClient(client);
  if (!db) return EMPTY_STATS;
  try {
    const [total, verdictGroups, sourceGroups, sums] = await Promise.all([
      db.review.count(),
      db.review.groupBy({ by: ["verdict"], _count: { _all: true } }),
      db.review.groupBy({ by: ["source"], _count: { _all: true } }),
      db.review.aggregate({
        _sum: {
          criticalCount: true,
          majorCount: true,
          minorCount: true,
          nitCount: true,
        },
      }),
    ]);
    const stats: ReviewStats = {
      total,
      byVerdict: { approve: 0, comment: 0, request_changes: 0 },
      bySource: { llm: 0, fallback: 0 },
      findingsBySeverity: {
        critical: sums._sum.criticalCount ?? 0,
        major: sums._sum.majorCount ?? 0,
        minor: sums._sum.minorCount ?? 0,
        nit: sums._sum.nitCount ?? 0,
      },
    };
    for (const g of verdictGroups) {
      const verdict = verdictSchema.safeParse(g.verdict);
      if (verdict.success) stats.byVerdict[verdict.data] = g._count._all;
    }
    for (const g of sourceGroups) {
      if (g.source === "llm" || g.source === "fallback") {
        stats.bySource[g.source] = g._count._all;
      }
    }
    return stats;
  } catch (error) {
    console.error(
      JSON.stringify({
        msg: "db: getReviewStats failed",
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
    return EMPTY_STATS;
  }
}

// ---------------------------------------------------------------------------
// Dashboard data: live, demo, or honest empty
// ---------------------------------------------------------------------------

export type DashboardData =
  | { mode: "demo"; reviews: ReviewView[]; stats: ReviewStats }
  | { mode: "live"; reviews: ReviewView[]; stats: ReviewStats; total: number };

/**
 * What the home page renders. No DATABASE_URL -> labelled demo data so
 * the deployed page demonstrates itself. With a database -> real rows
 * (possibly zero: the UI shows an honest empty state, not fake data).
 */
export async function getDashboardData(
  client?: DbClient | null,
): Promise<DashboardData> {
  const db = await resolveClient(client);
  if (!db) {
    return {
      mode: "demo",
      reviews: DEMO_REVIEWS,
      stats: computeStats(DEMO_REVIEWS),
    };
  }
  const [{ reviews, total }, stats] = await Promise.all([
    listReviews({ pageSize: 20 }, db),
    getReviewStats(db),
  ]);
  return { mode: "live", reviews, stats, total };
}
