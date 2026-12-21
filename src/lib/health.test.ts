import { describe, expect, it } from "vitest";
import { getHealthStatus } from "./health";

describe("getHealthStatus", () => {
  it("reports all integrations unconfigured with an empty env", () => {
    expect(getHealthStatus({})).toEqual({
      ok: true,
      service: "pr-review-bot",
      integrations: {
        webhookSecret: false,
        githubToken: false,
        llm: false,
        database: false,
      },
    });
  });

  it("reports configured integrations as booleans only, never values", () => {
    const status = getHealthStatus({
      GITHUB_WEBHOOK_SECRET: "super-secret-value",
      GITHUB_TOKEN: "github_pat_secret",
      LLM_API_KEY: "llm-secret",
      DATABASE_URL: "postgresql://user:password@host/db",
    });
    expect(status.integrations).toEqual({
      webhookSecret: true,
      githubToken: true,
      llm: true,
      database: true,
    });
    const serialised = JSON.stringify(status);
    expect(serialised).not.toContain("super-secret-value");
    expect(serialised).not.toContain("github_pat_secret");
    expect(serialised).not.toContain("password");
  });

  it("treats blank/whitespace values as unconfigured", () => {
    const status = getHealthStatus({ GITHUB_TOKEN: "   ", LLM_API_KEY: "" });
    expect(status.integrations.githubToken).toBe(false);
    expect(status.integrations.llm).toBe(false);
  });
});
