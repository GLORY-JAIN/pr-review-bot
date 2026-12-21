import type { PullRequestFile } from "./diff";

/**
 * A small typed GitHub REST client — the handful of endpoints the bot
 * needs: read PR files (Phase 2), list/create/update PR comments
 * (Phase 4).
 *
 * Why not the official SDK (Octokit)? For a few endpoints, plain `fetch`
 * keeps the moving parts visible: headers, pagination, status codes,
 * rate-limit headers. Those are exactly the concepts worth learning, and
 * an SDK would hide them. If the bot grows to many endpoints (Phase 5+
 * GitHub App auth), Octokit becomes worth it.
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

const PER_PAGE = 100; // GitHub's maximum page size for these endpoints.

type ClientOptions = {
  /** Fine-grained PAT. Phase 2 only read, so "Pull requests: Read-only"
   *  sufficed; Phase 4 posting comments needs "Pull requests: Read and
   *  write" (see .env.example). Optional for reads on public repos, but
   *  with a much lower rate limit (60/hr vs 5,000/hr); writes always
   *  require a token. */
  token?: string;
  timeoutMs?: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchFn?: typeof fetch;
  baseUrl?: string;
};

function buildHeaders(token?: string, hasBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    // GitHub rejects API requests without a User-Agent.
    "User-Agent": "pr-review-bot",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

/** One API request with shared auth, timeout, and error mapping. */
async function apiRequest(
  url: string,
  options: ClientOptions & { method?: string; body?: unknown },
): Promise<unknown> {
  const { token, timeoutMs = 10_000, fetchFn = fetch, method = "GET", body } = options;
  let response: Response;
  try {
    response = await fetchFn(url, {
      method,
      headers: buildHeaders(token, body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
  if (!response.ok) throw await toApiError(response);
  return response.json() as Promise<unknown>;
}

/**
 * Fetch every page of a list endpoint. A short page means we've reached
 * the end. (GitHub also sends Link headers for pagination; page size is
 * simpler and reliable here.) `maxPages` caps runaway pagination.
 */
async function fetchAllPages<T>(
  basePath: string,
  options: ClientOptions & { maxPages?: number },
): Promise<T[]> {
  const { maxPages = 10, baseUrl = "https://api.github.com" } = options;
  const items: T[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const separator = basePath.includes("?") ? "&" : "?";
    const batch = await apiRequest(
      `${baseUrl}${basePath}${separator}per_page=${PER_PAGE}&page=${page}`,
      options,
    );
    if (!Array.isArray(batch)) {
      throw new GitHubApiError("GitHub API returned an unexpected response shape", {
        status: 200,
      });
    }
    items.push(...(batch as T[]));
    if (batch.length < PER_PAGE) break;
  }
  return items;
}

export type FetchPullRequestFilesOptions = ClientOptions & {
  owner: string;
  repo: string;
  pullNumber: number;
  /** Safety cap so a giant PR can't page forever. 10 pages × 100 = 1,000 files. */
  maxPages?: number;
};

export async function fetchPullRequestFiles(
  options: FetchPullRequestFilesOptions,
): Promise<PullRequestFile[]> {
  const { owner, repo, pullNumber } = options;
  return fetchAllPages<PullRequestFile>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/files`,
    options,
  );
}

// --- PR comments (Phase 4) -------------------------------------------------
//
// Pull request conversation comments are "issue comments" in the REST
// API (a PR is an issue with code attached). That is why the endpoints
// say /issues/, not /pulls/ — a classic GitHub API gotcha.

export type IssueComment = {
  id: number;
  body: string;
  html_url: string;
  user?: { login: string } | null;
};

export type ListIssueCommentsOptions = ClientOptions & {
  owner: string;
  repo: string;
  /** PR number (issue comments are addressed by issue/PR number). */
  issueNumber: number;
  maxPages?: number;
};

export async function listIssueComments(
  options: ListIssueCommentsOptions,
): Promise<IssueComment[]> {
  const { owner, repo, issueNumber } = options;
  return fetchAllPages<IssueComment>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments`,
    options,
  );
}

export type CreateIssueCommentOptions = ClientOptions & {
  owner: string;
  repo: string;
  issueNumber: number;
  body: string;
};

export async function createIssueComment(
  options: CreateIssueCommentOptions,
): Promise<IssueComment> {
  const { owner, repo, issueNumber, body, baseUrl = "https://api.github.com" } = options;
  const result = await apiRequest(
    `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments`,
    { ...options, method: "POST", body: { body } },
  );
  return result as IssueComment;
}

export type UpdateIssueCommentOptions = ClientOptions & {
  owner: string;
  repo: string;
  commentId: number;
  body: string;
};

export async function updateIssueComment(
  options: UpdateIssueCommentOptions,
): Promise<IssueComment> {
  const { owner, repo, commentId, body, baseUrl = "https://api.github.com" } = options;
  // Note the path: updating addresses the comment directly, without the
  // issue number — /issues/comments/{id}, not /issues/{n}/comments/{id}.
  const result = await apiRequest(
    `${baseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments/${commentId}`,
    { ...options, method: "PATCH", body: { body } },
  );
  return result as IssueComment;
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
    403: "token lacks permission for this repository (posting needs Pull requests: Read and write)",
    404: "repository or pull request not found (or token cannot see it)",
  };
  const hint = hints[response.status];

  return new GitHubApiError(
    `GitHub API error ${response.status}${hint ? ` (${hint})` : ""}${detail ? `: ${detail}` : ""}`,
    { status: response.status, rateLimitReset },
  );
}
