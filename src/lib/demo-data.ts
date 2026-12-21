import type { ReviewView } from "./reviews-repo";

/**
 * Clearly-labelled demo reviews.
 *
 * Shown on the dashboard ONLY when DATABASE_URL is unset, so a fresh
 * deploy never looks broken — and always marked as demo in the UI, so
 * nobody (including a recruiter) mistakes sample data for real usage.
 * The same rows are inserted by `npm run db:seed` once a real database
 * exists; their repo names say "(demo)" for the same reason.
 */

const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000);

export const DEMO_REVIEWS: ReviewView[] = [
  {
    id: "demo-1",
    isDemo: true,
    repoOwner: "GLORY-JAIN",
    repoName: "hirex (demo)",
    prNumber: 42,
    prTitle: "Add server-side jobs API with demo seed data",
    headSha: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    summary:
      "Moves job listings from localStorage to a real API with a Job model and an idempotent seed script. Solid direction; one auth check is missing on the new route.",
    verdict: "request_changes",
    source: "llm",
    model: "gemini-2.5-flash",
    findings: [
      {
        severity: "major",
        file: "backend/routes/job.routes.js",
        line: 18,
        title: "Job creation route has no auth middleware",
        detail:
          "POST /api/jobs accepts requests from anyone, so an unauthenticated visitor could create listings. The other write routes all sit behind the auth middleware.",
        suggestion: "Add the existing auth + recruiter-role middleware to this route.",
      },
      {
        severity: "minor",
        file: "backend/scripts/seed.js",
        title: "Seed logs demo password to stdout",
        detail: "Fine for local demo data, but the log line will end up in production logs too.",
        suggestion: "Log the demo emails only, not the password.",
      },
    ],
    missingTests: ["No test that POST /api/jobs rejects unauthenticated requests"],
    positives: [
      "Seed is idempotent — upserts keyed by slug instead of blind inserts",
      "Demo data is clearly labelled as fictional",
    ],
    counts: { critical: 0, major: 1, minor: 1, nit: 0 },
    commentAction: "created",
    commentUrl: null,
    createdAt: hoursAgo(5),
  },
  {
    id: "demo-2",
    isDemo: true,
    repoOwner: "GLORY-JAIN",
    repoName: "pr-review-bot (demo)",
    prNumber: 7,
    prTitle: "Phase 4: idempotent PR review comment",
    headSha: "b86889e6a970b65bd00549e4b68c1b9e6f51800f",
    summary:
      "Adds marker-based idempotency so duplicate webhook deliveries skip and new commits update the same comment. Well tested; one inefficiency worth noting.",
    verdict: "comment",
    source: "llm",
    model: "gemini-2.5-flash",
    findings: [
      {
        severity: "minor",
        file: "src/app/api/webhook/route.ts",
        title: "Review is generated before the duplicate check",
        detail:
          "On a redelivered webhook the LLM call still runs before the marker check decides to skip posting, wasting tokens. A database lookup by head SHA (Phase 5) can short-circuit earlier.",
      },
      {
        severity: "nit",
        file: "src/lib/comment.ts",
        line: 31,
        title: "Magic number for comment length cap",
        detail: "65000 appears inline; a named constant would explain the GitHub limit it stays under.",
      },
    ],
    missingTests: [],
    positives: [
      "Marker is placed first so truncation can never eat it",
      "Closed/merged PR guard prevents posting on stale events",
    ],
    counts: { critical: 0, major: 0, minor: 1, nit: 1 },
    commentAction: "updated",
    commentUrl: null,
    createdAt: hoursAgo(26),
  },
  {
    id: "demo-3",
    isDemo: true,
    repoOwner: "GLORY-JAIN",
    repoName: "ruraledu (demo)",
    prNumber: 15,
    prTitle: "Offline sync queue for lesson progress",
    headSha: "c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4",
    summary:
      "Queues progress updates in IndexedDB and syncs on reconnect. Clean implementation with tests for the retry path. (Heuristic fallback review — AI was unavailable for this demo row.)",
    verdict: "approve",
    source: "fallback",
    findings: [],
    missingTests: [],
    positives: ["No debug statements or TODOs in added lines"],
    counts: { critical: 0, major: 0, minor: 0, nit: 0 },
    commentAction: "created",
    commentUrl: null,
    createdAt: hoursAgo(50),
  },
];

export function getDemoReview(id: string): ReviewView | null {
  return DEMO_REVIEWS.find((r) => r.id === id) ?? null;
}
