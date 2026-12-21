import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getReviewById } from "@/lib/reviews-repo";
import type { Severity } from "@/lib/review-schema";

/**
 * Review detail page. Server component; `params` is a Promise in this
 * Next.js version. Demo ids (demo-1, ...) resolve from demo data when
 * no database is configured, so the demo dashboard is fully clickable.
 */

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "🔴 Critical",
  major: "🟠 Major",
  minor: "🟡 Minor",
  nit: "⚪ Nit",
};

const VERDICT_LABEL = {
  approve: "✅ Approve",
  comment: "💬 Comment",
  request_changes: "🛑 Request changes",
} as const;

export default function ReviewDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <main className="dashboard">
      <p>
        <Link href="/">← All reviews</Link>
      </p>
      <Suspense fallback={<p>Loading review…</p>}>
        <ReviewDetail params={params} />
      </Suspense>
    </main>
  );
}

async function ReviewDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  const review = await getReviewById(id);
  if (!review) notFound();

  return (
    <>
      <h1 style={{ marginTop: "1rem" }}>
        {review.repoOwner}/{review.repoName} #{review.prNumber}
      </h1>
      <p className="subtitle">{review.prTitle}</p>

      {review.isDemo && (
        <div className="demo-banner" role="note">
          <strong>Demo review</strong> — sample data shown because no
          database is connected yet.
        </div>
      )}

      <p>
        <span className={`badge badge-${review.verdict}`}>
          {VERDICT_LABEL[review.verdict]}
        </span>{" "}
        <span className="review-meta" style={{ display: "inline-flex" }}>
          <span>
            {review.source === "llm"
              ? `AI review${review.model ? ` (${review.model})` : ""}`
              : "Heuristic fallback review"}
          </span>
          <span>
            commit <code>{review.headSha.slice(0, 7)}</code>
          </span>
          <span>{review.createdAt.toLocaleString()}</span>
          {review.commentUrl && (
            <a href={review.commentUrl} target="_blank" rel="noreferrer">
              View PR comment ↗
            </a>
          )}
        </span>
      </p>

      <h2 style={{ margin: "1.5rem 0 .5rem" }}>Summary</h2>
      <p>{review.summary}</p>

      {review.findings.length > 0 && (
        <>
          <h2 style={{ margin: "1.5rem 0 .5rem" }}>Findings</h2>
          {review.findings.map((finding, i) => (
            <div
              key={i}
              className={`finding finding-${finding.severity}`}
            >
              <p>
                <strong>
                  {SEVERITY_LABEL[finding.severity]} — {finding.title}
                </strong>{" "}
                <code>
                  {finding.file}
                  {finding.line ? `:${finding.line}` : ""}
                </code>
              </p>
              <p>{finding.detail}</p>
              {finding.suggestion && (
                <p>
                  <em>Suggestion:</em> {finding.suggestion}
                </p>
              )}
            </div>
          ))}
        </>
      )}

      {review.missingTests.length > 0 && (
        <>
          <h2 style={{ margin: "1.5rem 0 .5rem" }}>🧪 Missing tests</h2>
          <ul style={{ paddingLeft: "1.25rem" }}>
            {review.missingTests.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </>
      )}

      {review.positives.length > 0 && (
        <>
          <h2 style={{ margin: "1.5rem 0 .5rem" }}>👍 Positives</h2>
          <ul style={{ paddingLeft: "1.25rem" }}>
            {review.positives.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
