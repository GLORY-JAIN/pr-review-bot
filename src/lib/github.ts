import type { PullRequestFile } from "./diff";

/**
 * A small typed GitHub REST client — just the one endpoint Phase 2 needs.
 *
 * Why not the official SDK (Octokit)? For one endpoint, plain `fetch`
 * keeps the moving parts visible: headers, pagination, status codes,
 * rate-limit headers. Those are exactly the concepts worth learning, and
 * an SDK would hide them. If the bot grows to many endpoints (Phase 4+
 * posting comments, Phase 5+ GitHub App auth), Octokit becomes worth it.
 */

export class GitHubApiError extends Error {
  readonly status: number;
  /** When the rate limit resets, if GitHub told us. */
  readonly rateLimitReset: Date | null;
  readonly isRateLimit: boolean;

  constructor(
    message: string,
    options: { status: number; rateLimitReset?: Date | null; isRateLimit?: boolean },
  ) {
    super(message);
    this.name = "GitHubApiError";
    this.status = options.status;
    this.rateLimitReset = options.rateLimitReset ?? null;
    this.isRateLimit = options.isRateLimit ?? false;
  }
}

export type FetchPullRequestFilesOptions = {
  owner: string;
  repo: string;
  pullNumber: number;
  /** Fine-grained PAT. Optional: public repos work unauthenticated,
   *  but with a much lower rate limit (60/hr vs 5,000/hr). */
  token?: string;
  /** Safety cap so a giant PR can't page forever. 10 pages × 100 = 1,000 files. */
  maxPages?: number;
  timeoutMs?: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

const PER_PAGE = 100; // GitHub's maximum page size for this endpoint.

export async function fetchPullRequestFiles(
  options: FetchPullRequestFilesOptions,
): Promise<PullRequestFile[]> {
  const {
    owner,
    repo,
    pullNumber,
    token,
    maxPages = 10,
    timeoutMs = 10_000,
    fetchFn = fetch,
    baseUrl = "https://api.github.com",
  } = options;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    // GitHub rejects API requests without a User-Agent.
    "User-Agent": "pr-review-bot",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const files: PullRequestFile[] = [];

  for (let page = 1; page <= maxPages; page++) {
    const url =
      `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
      `/pulls/${pullNumber}/files?per_page=${PER_PAGE}&page=${page}`;

    let response: Response;
    try {
      response = await fetchFn(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new GitHubApiError(
        timedOut
          ? `GitHub API request timed out after ${timeoutMs}ms`
          : `GitHub API request failed: ${error instanceof Error ? error.message : "network error"}`,
        { status: 0 },
      );
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    const batch = (await response.json()) as unknown;
    if (!Array.isArray(batch)) {
      throw new GitHubApiError("GitHub API returned an unexpected response shape", {
        status: response.status,
      });
    }

    files.push(...(batch as PullRequestFile[]));

    // A short page means we've reached the end. (GitHub also sends Link
    // headers for pagination; page size is simpler and reliable here.)
    if (batch.length < PER_PAGE) {
      break;
    }
  }

  return files;
}

async function toApiError(response: Response): Promise<GitHubApiError> {
  let detail = "";
  try {
    const body = (await response.json()) as { message?: string };
    detail = body.message ?? "";
  } catch {
    // Non-JSON error body — the status code alone will have to do.
  }

  const remaining = response.headers.get("x-ratelimit-remaining");
  const resetHeader = response.headers.get("x-ratelimit-reset");
  const retryAfter = response.headers.get("retry-after");
  const rateLimitReset = resetHeader
    ? new Date(Number(resetHeader) * 1000)
    : retryAfter
      ? new Date(Date.now() + Number(retryAfter) * 1000)
      : null;

  const isRateLimit =
    response.status === 429 ||
    (response.status === 403 && (remaining === "0" || retryAfter !== null));

  if (isRateLimit) {
    return new GitHubApiError(
      `GitHub API rate limit exceeded${rateLimitReset ? `; resets at ${rateLimitReset.toISOString()}` : ""}`,
      { status: response.status, rateLimitReset, isRateLimit: true },
    );
  }

  const hints: Record<number, string> = {
    401: "bad or expired GITHUB_TOKEN",
    403: "token lacks permission for this repository",
    404: "repository or pull request not found (or token cannot see it)",
  };
  const hint = hints[response.status];

  return new GitHubApiError(
    `GitHub API error ${response.status}${hint ? ` (${hint})` : ""}${detail ? `: ${detail}` : ""}`,
    { status: response.status, rateLimitReset },
  );
}
