import type { GeneratedReview } from "./review";
import type { Severity, Verdict } from "./review-schema";

/**
 * Render a validated review as GitHub-flavoured markdown.
 * Pure function: same review in, same markdown out. Phase 4 will post
 * exactly this string as the PR comment, so it is unit-tested now.
 */

const VERDICT_LINE: Record<Verdict, string> = {
  approve: "✅ **Verdict: Approve**",
  comment: "💬 **Verdict: Comment**",
  request_changes: "🛑 **Verdict: Request changes**",
};

const SEVERITY_HEADING: Record<Severity, string> = {
  critical: "🔴 Critical",
  major: "🟠 Major",
  minor: "🟡 Minor",
  nit: "⚪ Nits",
};

const SEVERITY_ORDER: Severity[] = ["critical", "major", "minor", "nit"];

export function formatReviewMarkdown(generated: GeneratedReview): string {
  const { review, source, model } = generated;
  const lines: string[] = [];

  lines.push("## 🤖 PR Review Bot");
  lines.push("");
  lines.push(VERDICT_LINE[review.verdict]);
  lines.push("");
  lines.push(review.summary);

  if (review.findings.length > 0) {
    lines.push("");
    lines.push("### Findings");
    for (const severity of SEVERITY_ORDER) {
      const group = review.findings.filter((f) => f.severity === severity);
      if (group.length === 0) continue;
      lines.push("");
      lines.push(`#### ${SEVERITY_HEADING[severity]}`);
      for (const f of group) {
        const location = f.line ? `\`${f.file}:${f.line}\`` : `\`${f.file}\``;
        lines.push(`- **${f.title}** (${location})`);
        lines.push(`  ${f.detail}`);
        if (f.suggestion) lines.push(`  _Suggestion:_ ${f.suggestion}`);
      }
    }
  }

  if (review.missingTests.length > 0) {
    lines.push("");
    lines.push("### 🧪 Missing tests");
    for (const t of review.missingTests) lines.push(`- ${t}`);
  }

  if (review.positives.length > 0) {
    lines.push("");
    lines.push("### 👍 Positives");
    for (const p of review.positives) lines.push(`- ${p}`);
  }

  lines.push("");
  lines.push("---");
  lines.push(
    source === "llm"
      ? `_AI-generated review${model ? ` (${model})` : ""} by pr-review-bot. Verify before acting on it._`
      : "_Heuristic fallback review by pr-review-bot (AI review unavailable). Rule-based checks only._",
  );

  return lines.join("\n");
}

/** Finding counts by severity, for logs and the webhook response. */
export function findingCounts(generated: GeneratedReview): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, major: 0, minor: 0, nit: 0 };
  for (const f of generated.review.findings) counts[f.severity] += 1;
  return counts;
}
