import { describe, expect, it, vi } from "vitest";
import { DEMO_REVIEWS, getDemoReview } from "./demo-data";
import {
  computeStats,
  decideExistingReview,
  EMPTY_STATS,
  findExistingReview,
  getDashboardData,
  getReviewById,
  getReviewStats,
  listReviews,
  rowToView,
  saveReview,
  toReviewRow,
  viewToGenerated,
  type DbClient,
  type ReviewRow,
  type SaveReviewInput,
} from "./reviews-repo";
import { reviewSchema } from "./review-schema";

const input: SaveReviewInput = {
  repoOwner: "GLORY-JAIN",
  repoName: "pr-review-bot",
  prNumber: 9,
  prTitle: "Phase 5: database + dashboard",
  headSha: "abc123",
  generated: {
    source: "llm",
    model: "gemini-2.5-flash",
    review: {
      summary: "Adds persistence and a dashboard.",
      verdict: "comment",
      findings: [
        {
          severity: "major",
          file: "src/lib/db.ts",
          line: 12,
          title: "Example",
          detail: "Detail",
        },
        { severity: "nit", file: "README.md", title: "Nit", detail: "Detail" },
      ],
      missingTests: ["A test"],
      positives: ["Graceful degradation"],
    },
  },
  commentAction: "created",
  commentUrl: "https://github.com/GLORY-JAIN/pr-review-bot/pull/9#issuecomment-1",
};

function fakeRow(overrides: Partial<ReviewRow> = {}): ReviewRow {
  return {
    id: "row-1",
    createdAt: new Date("2026-12-21T06:00:00Z"),
    updatedAt: new Date("2026-12-21T06:00:00Z"),
    ...toReviewRow(input),
    ...overrides,
  };
}

function fakeClient(overrides: Partial<DbClient["review"]> = {}): DbClient {
  return {
    review: {
      upsert: vi.fn(async () => fakeRow()),
      findUnique: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      groupBy: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _sum: {} })),
      ...overrides,
    },
  } as DbClient;
}

describe("toReviewRow / rowToView mapping", () => {
  it("denormalises finding counts and keeps JSON payloads", () => {
    const row = toReviewRow(input);
    expect(row.majorCount).toBe(1);
    expect(row.nitCount).toBe(1);
    expect(row.criticalCount).toBe(0);
    expect(row.findings).toHaveLength(2);
    expect(row.model).toBe("gemini-2.5-flash");
  });

  it("round-trips row -> view -> generated review", () => {
    const view = rowToView(fakeRow());
    expect(view.verdict).toBe("comment");
    expect(view.counts).toEqual({ critical: 0, major: 1, minor: 0, nit: 1 });
    const generated = viewToGenerated(view);
    expect(generated.review.summary).toBe(input.generated.review.summary);
    expect(generated.source).toBe("llm");
  });

  it("degrades corrupt JSON columns to empty arrays instead of throwing", () => {
    const view = rowToView(
      fakeRow({ findings: "not-an-array", missingTests: 42, verdict: "bogus" }),
    );
    expect(view.findings).toEqual([]);
    expect(view.missingTests).toEqual([]);
    expect(view.verdict).toBe("comment");
  });
});

describe("computeStats", () => {
  it("aggregates verdicts, sources, and severities", () => {
    const stats = computeStats(DEMO_REVIEWS);
    expect(stats.total).toBe(DEMO_REVIEWS.length);
    expect(stats.byVerdict.request_changes).toBe(1);
    expect(stats.byVerdict.approve).toBe(1);
    expect(stats.bySource.llm + stats.bySource.fallback).toBe(stats.total);
    expect(stats.findingsBySeverity.major).toBe(1);
  });

  it("empty input gives empty stats", () => {
    expect(computeStats([])).toEqual(EMPTY_STATS);
  });
});

describe("demo data", () => {
  it("every demo review satisfies the Phase 3 review schema and is labelled", () => {
    for (const demo of DEMO_REVIEWS) {
      expect(demo.isDemo).toBe(true);
      expect(demo.repoName).toContain("(demo)");
      const parsed = reviewSchema.safeParse({
        summary: demo.summary,
        verdict: demo.verdict,
        findings: demo.findings,
        missingTests: demo.missingTests,
        positives: demo.positives,
      });
      expect(parsed.success).toBe(true);
      // Counts must match the findings they summarise.
      const actual = { critical: 0, major: 0, minor: 0, nit: 0 };
      for (const f of demo.findings) actual[f.severity] += 1;
      expect(demo.counts).toEqual(actual);
    }
  });

  it("demo ids resolve for the detail page", () => {
    expect(getDemoReview("demo-1")?.prNumber).toBe(42);
    expect(getDemoReview("nope")).toBeNull();
  });
});

describe("decideExistingReview (DB idempotency)", () => {
  it("proceeds when nothing is stored", () => {
    expect(decideExistingReview(null)).toEqual({ action: "proceed" });
  });

  it("skips duplicate deliveries when the comment already posted", () => {
    const existing = rowToView(fakeRow({ commentAction: "created" }));
    expect(decideExistingReview(existing).action).toBe("skip-duplicate");
  });

  it("re-posts the stored review when posting failed last time", () => {
    const existing = rowToView(fakeRow({ commentAction: "failed" }));
    expect(decideExistingReview(existing).action).toBe("repost-stored");
  });
});

describe("repository graceful absence (no database)", () => {
  it("saveReview no-ops and returns null", async () => {
    await expect(saveReview(input, null)).resolves.toBeNull();
  });

  it("reads return empty results", async () => {
    await expect(
      findExistingReview(
        { repoOwner: "a", repoName: "b", prNumber: 1, headSha: "x" },
        null,
      ),
    ).resolves.toBeNull();
    await expect(listReviews({}, null)).resolves.toEqual({
      reviews: [],
      total: 0,
    });
    await expect(getReviewStats(null)).resolves.toEqual(EMPTY_STATS);
  });

  it("dashboard falls back to labelled demo data", async () => {
    const data = await getDashboardData(null);
    expect(data.mode).toBe("demo");
    expect(data.reviews.every((r) => r.isDemo)).toBe(true);
    expect(data.stats.total).toBe(DEMO_REVIEWS.length);
  });

  it("demo detail ids work without a database", async () => {
    await expect(getReviewById("demo-2", null)).resolves.toMatchObject({
      id: "demo-2",
    });
    await expect(getReviewById("missing", null)).resolves.toBeNull();
  });
});

describe("repository with a fake client", () => {
  it("saveReview upserts on the unique idempotency key", async () => {
    const upsert = vi.fn(async () => fakeRow());
    const saved = await saveReview(input, fakeClient({ upsert }));
    expect(saved?.id).toBe("row-1");
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          repoOwner_repoName_prNumber_headSha: {
            repoOwner: "GLORY-JAIN",
            repoName: "pr-review-bot",
            prNumber: 9,
            headSha: "abc123",
          },
        },
      }),
    );
  });

  it("saveReview swallows DB errors", async () => {
    const client = fakeClient({
      upsert: vi.fn(async () => {
        throw new Error("connection refused");
      }),
    });
    await expect(saveReview(input, client)).resolves.toBeNull();
  });

  it("listReviews paginates and filters", async () => {
    const findMany = vi.fn(async () => [fakeRow()]);
    const count = vi.fn(async () => 41);
    const result = await listReviews(
      { page: 2, pageSize: 20, verdict: "comment" },
      fakeClient({ findMany, count }),
    );
    expect(result.total).toBe(41);
    expect(result.reviews).toHaveLength(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 20, take: 20, where: { verdict: "comment" } }),
    );
  });

  it("getReviewStats maps groupBy/aggregate results", async () => {
    const client = fakeClient({
      count: vi.fn(async () => 10),
      groupBy: vi.fn(async ({ by }: { by: string[] }) =>
        by[0] === "verdict"
          ? [
              { verdict: "approve", _count: { _all: 6 } },
              { verdict: "request_changes", _count: { _all: 4 } },
            ]
          : [
              { source: "llm", _count: { _all: 8 } },
              { source: "fallback", _count: { _all: 2 } },
            ],
      ) as DbClient["review"]["groupBy"],
      aggregate: vi.fn(async () => ({
        _sum: { criticalCount: 1, majorCount: 3, minorCount: null, nitCount: 5 },
      })),
    });
    const stats = await getReviewStats(client);
    expect(stats.total).toBe(10);
    expect(stats.byVerdict).toEqual({ approve: 6, comment: 0, request_changes: 4 });
    expect(stats.bySource).toEqual({ llm: 8, fallback: 2 });
    expect(stats.findingsBySeverity).toEqual({
      critical: 1,
      major: 3,
      minor: 0,
      nit: 5,
    });
  });

  it("dashboard is live (and honestly empty) with a database", async () => {
    const data = await getDashboardData(fakeClient());
    expect(data.mode).toBe("live");
    expect(data.reviews).toEqual([]);
    expect(data.stats).toEqual(EMPTY_STATS);
  });
});
