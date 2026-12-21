import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { getDashboardData, type ReviewView } from "@/lib/reviews-repo";

/**
 * Phase 5 dashboard (server component).
 *
 * Data is fetched on the server per request — no client-side fetching,
 * no API route of our own to maintain. `connection()` tells Next.js
 * this page depends on the incoming request / live data and must not
 * be prerendered at build time (when DATABASE_URL may not even exist).
 *
 * Honesty rules: without DATABASE_URL we show labelled demo data with a
 * banner; with a database and zero reviews we show an empty state.
 * Demo rows are never passed off as real usage.
 */

const VERDICT_LABEL: Record<ReviewView["verdict"], string> = {
  approve: "✅ Approve",
  comment: "💬 Comment",
  request_changes: "🛑 Request changes",
};

function timeAgo(date: Date): string {
  const hours = Math.floor((Date.now() - date.getTime()) / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

export default function Home() {
  return (
    <main className="dashboard">
      <h1>🤖 PR Review Bot</h1>
      <p className="subtitle">
        AI reviews of pull requests — verdicts, findings, and missing tests,
        posted back to GitHub as one living comment per PR.
      </p>
      {/* Static shell renders instantly; live/demo data streams in behind
          Suspense (this Next.js version prerenders shells and requires
          request-time data to be wrapped). */}
      <Suspense fallback={<p>Loading reviews…</p>}>
        <Dashboard />
      </Suspense>
    </main>
  );
}

async function Dashboard() {
  await connection();
  const data = await getDashboardData();
  const { stats, reviews } = data;

  return (
    <>

      {data.mode === "demo" && (
        <div className="demo-banner" role="note">
          <strong>Demo mode:</strong> no database is connected yet
          (<code>DATABASE_URL</code> unset), so these are clearly-labelled
          sample reviews. Connect a free Neon/Supabase Postgres and run the
          migration to see real history here — see README, Phase 5.
        </div>
      )}

      <section className="stats" aria-label="Review statistics">
        <div className="stat-card">
          <div className="value">{stats.total}</div>
          <div className="label">
            Total reviews{data.mode === "demo" ? " (demo)" : ""}
          </div>
        </div>
        <div className="stat-card">
          <div className="value">{stats.byVerdict.approve}</div>
          <div className="label">✅ Approved</div>
        </div>
        <div className="stat-card">
          <div className="value">{stats.byVerdict.request_changes}</div>
          <div className="label">🛑 Changes requested</div>
        </div>
        <div className="stat-card">
          <div className="value">{stats.findingsBySeverity.critical}</div>
          <div className="label">🔴 Critical findings</div>
        </div>
        <div className="stat-card">
          <div className="value">
            {stats.bySource.llm}
            <span style={{ fontSize: "1rem", opacity: 0.6 }}>
              {" "}
              / {stats.bySource.fallback} fallback
            </span>
          </div>
          <div className="label">AI reviews</div>
        </div>
      </section>

      <h2 style={{ marginBottom: "1rem" }}>Recent reviews</h2>
      {reviews.length === 0 ? (
        <div className="empty-state">
          <p>
            <strong>No reviews yet.</strong>
          </p>
          <p>
            Connect the webhook to a repository and open a pull request — the
            first review will appear here and as a comment on the PR.
          </p>
        </div>
      ) : (
        <ul className="review-list">
          {reviews.map((review) => (
            <li key={review.id} className="review-row">
              <div>
                <span className={`badge badge-${review.verdict}`}>
                  {VERDICT_LABEL[review.verdict]}
                </span>{" "}
                {review.isDemo && (
                  <span className="badge badge-demo">demo</span>
                )}{" "}
                <Link href={`/reviews/${review.id}`}>
                  {review.repoOwner}/{review.repoName} #{review.prNumber} —{" "}
                  {review.prTitle}
                </Link>
              </div>
              <div className="review-meta">
                <span>
                  🔴 {review.counts.critical} · 🟠 {review.counts.major} · 🟡{" "}
                  {review.counts.minor} · ⚪ {review.counts.nit}
                </span>
                <span>
                  {review.source === "llm"
                    ? `AI${review.model ? ` (${review.model})` : ""}`
                    : "heuristic fallback"}
                </span>
                <span>{timeAgo(review.createdAt)}</span>
                <span>
                  commit <code>{review.headSha.slice(0, 7)}</code>
                </span>
                {review.commentUrl && (
                  <a href={review.commentUrl} target="_blank" rel="noreferrer">
                    View PR comment ↗
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
