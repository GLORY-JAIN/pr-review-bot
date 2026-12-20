import { z } from "zod";

/**
 * The review contract.
 *
 * An LLM returns *text*. Text is not an API. Before anything downstream
 * (markdown formatting in Phase 3, posting comments in Phase 4, storing in
 * a database in Phase 5) touches the model's output, it must pass this
 * schema. If it doesn't, we retry once with a repair prompt and then fall
 * back to a deterministic heuristic review — we never ship unvalidated
 * model output and we never crash the webhook over it.
 *
 * The max lengths/counts are deliberate: a review is a summary for a busy
 * human, not an essay, and unbounded arrays are how a confused model turns
 * into a 40,000-character PR comment.
 */

export const severitySchema = z.enum(["critical", "major", "minor", "nit"]);
export type Severity = z.infer<typeof severitySchema>;

export const verdictSchema = z.enum(["approve", "comment", "request_changes"]);
export type Verdict = z.infer<typeof verdictSchema>;

export const findingSchema = z.object({
  severity: severitySchema,
  /** Repo-relative path the finding refers to. */
  file: z.string().min(1).max(300),
  /** 1-based line in the new version of the file, if known. */
  line: z.number().int().positive().max(1_000_000).optional(),
  title: z.string().min(1).max(160),
  detail: z.string().min(1).max(1_500),
  suggestion: z.string().max(1_500).optional(),
});
export type Finding = z.infer<typeof findingSchema>;

export const reviewSchema = z.object({
  summary: z.string().min(1).max(2_000),
  verdict: verdictSchema,
  findings: z.array(findingSchema).max(30),
  missingTests: z.array(z.string().min(1).max(500)).max(10),
  positives: z.array(z.string().min(1).max(500)).max(10),
});
export type Review = z.infer<typeof reviewSchema>;

/**
 * A human-readable description of the schema, embedded in the prompt so the
 * model knows the exact shape to produce. Kept next to the schema so the
 * two are updated together.
 */
export const REVIEW_JSON_CONTRACT = `{
  "summary": string (1-3 sentences: what this PR does and overall quality),
  "verdict": "approve" | "comment" | "request_changes",
  "findings": [
    {
      "severity": "critical" | "major" | "minor" | "nit",
      "file": string (repo-relative path),
      "line": number (optional, 1-based line in the new file),
      "title": string (short headline),
      "detail": string (why it matters),
      "suggestion": string (optional, concrete fix)
    }
  ] (max 30, most severe first; empty array if none),
  "missingTests": string[] (max 10; tests that should exist but don't),
  "positives": string[] (max 10; things done well)
}`;

/**
 * Parse raw model text into a validated Review.
 * Tolerates markdown code fences (models love wrapping JSON in them even
 * when told not to). Returns a discriminated result instead of throwing so
 * the caller can decide between repair-retry and fallback.
 */
export function parseReview(
  raw: string,
): { ok: true; review: Review } | { ok: false; error: string } {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { ok: false, error: "output was not valid JSON" };
  }

  const result = reviewSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: `output did not match schema: ${issues}` };
  }
  return { ok: true, review: result.data };
}
