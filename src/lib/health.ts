/**
 * Health status for `GET /api/health`.
 *
 * Reports whether each integration is *configured* (env var present) —
 * booleans only, never values, prefixes, or lengths. A health endpoint is
 * usually public, so it must be safe to show anyone: it answers "is the
 * deploy wired up?" without leaking anything an attacker could use.
 * It deliberately does not test live connectivity to GitHub/the LLM/the
 * database: that would make a cheap uptime check slow, flaky, and
 * rate-limit-consuming.
 */

export type HealthStatus = {
  ok: true;
  service: "pr-review-bot";
  integrations: {
    /** GITHUB_WEBHOOK_SECRET set — webhook deliveries can be verified. */
    webhookSecret: boolean;
    /** GITHUB_TOKEN set — diff fetching + comment posting enabled. */
    githubToken: boolean;
    /** LLM_API_KEY set — AI reviews enabled (else heuristic fallback). */
    llm: boolean;
    /** DATABASE_URL set — review history + live dashboard enabled. */
    database: boolean;
  };
};

export function getHealthStatus(
  env: Record<string, string | undefined> = process.env,
): HealthStatus {
  const configured = (value: string | undefined) => Boolean(value?.trim());
  return {
    ok: true,
    service: "pr-review-bot",
    integrations: {
      webhookSecret: configured(env.GITHUB_WEBHOOK_SECRET),
      githubToken: configured(env.GITHUB_TOKEN),
      llm: configured(env.LLM_API_KEY),
      database: configured(env.DATABASE_URL),
    },
  };
}
