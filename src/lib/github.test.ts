import { describe, expect, it, vi } from "vitest";
import { fetchPullRequestFiles, GitHubApiError } from "./github";
import type { PullRequestFile } from "./diff";

function makeFiles(count: number, prefix: string): PullRequestFile[] {
  return Array.from({ length: count }, (_, i) => ({
    filename: `${prefix}-${i}.ts`,
    status: "modified",
    additions: 1,
    deletions: 0,
    patch: "+line",
  }));
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

const base = { owner: "GLORY-JAIN", repo: "pr-review-bot", pullNumber: 7 };

describe("fetchPullRequestFiles", () => {
  it("fetches one page and sends auth + API headers", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(makeFiles(3, "a")));
    const files = await fetchPullRequestFiles({
      ...base,
      token: "test-token",
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(files).toHaveLength(3);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/repos/GLORY-JAIN/pr-review-bot/pulls/7/files");
    expect(url).toContain("per_page=100&page=1");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
    expect(headers.Accept).toBe("application/vnd.github+json");
    expect(headers["User-Agent"]).toBe("pr-review-bot");
  });

  it("paginates until a short page", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(makeFiles(100, "p1")))
      .mockResolvedValueOnce(jsonResponse(makeFiles(100, "p2")))
      .mockResolvedValueOnce(jsonResponse(makeFiles(5, "p3")));

    const files = await fetchPullRequestFiles({
      ...base,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    expect(files).toHaveLength(205);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("stops at the maxPages cap", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(makeFiles(100, "x")));
    const files = await fetchPullRequestFiles({
      ...base,
      maxPages: 2,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(files).toHaveLength(200);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("maps 404 to a helpful error", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ message: "Not Found" }, { status: 404 }),
    );
    await expect(
      fetchPullRequestFiles({ ...base, fetchFn: fetchFn as unknown as typeof fetch }),
    ).rejects.toMatchObject({ status: 404, isRateLimit: false });
  });

  it("detects rate limiting and surfaces the reset time", async () => {
    const resetEpoch = 1_800_000_000;
    const fetchFn = vi.fn(async () =>
      jsonResponse(
        { message: "API rate limit exceeded" },
        {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(resetEpoch),
          },
        },
      ),
    );

    const error = await fetchPullRequestFiles({
      ...base,
      fetchFn: fetchFn as unknown as typeof fetch,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(GitHubApiError);
    const apiError = error as GitHubApiError;
    expect(apiError.isRateLimit).toBe(true);
    expect(apiError.rateLimitReset?.getTime()).toBe(resetEpoch * 1000);
    expect(apiError.message).toContain("rate limit");
  });

  it("maps timeouts to a status-0 error", async () => {
    const fetchFn = vi.fn(async () => {
      const error = new Error("The operation timed out");
      error.name = "TimeoutError";
      throw error;
    });
    await expect(
      fetchPullRequestFiles({ ...base, fetchFn: fetchFn as unknown as typeof fetch }),
    ).rejects.toMatchObject({ status: 0 });
  });
});
