/**
 * Lazy Prisma client singleton.
 *
 * Two problems this file solves:
 *
 * 1. Graceful absence. No DATABASE_URL yet (local dev, a fresh deploy, a
 *    preview without env vars) must not crash the app — the dashboard
 *    falls back to clearly-labelled demo data and the webhook simply
 *    doesn't persist. So getDb() returns null instead of throwing, and
 *    every caller is written to handle null.
 *
 * 2. Dev hot-reload. Next.js dev re-evaluates modules on every change; a
 *    naive `new PrismaClient()` at module scope would open a fresh
 *    connection pool each reload until Postgres refuses connections.
 *    Caching the client on globalThis (which survives reloads) is the
 *    standard Prisma + Next.js pattern.
 *
 * The client is imported dynamically and typed against the minimal
 * interface in reviews-repo.ts, so `next build` and typecheck succeed
 * even before `prisma generate` has run (e.g. in an environment without
 * network access to Prisma's engine CDN). On a normal deploy, postinstall
 * runs `prisma generate` and the real client is used.
 */

import type { DbClient } from "./reviews-repo";

const globalForDb = globalThis as unknown as {
  prReviewBotDb?: DbClient | null;
  prReviewBotDbPromise?: Promise<DbClient | null>;
};

/** True when a database is configured (does not test connectivity). */
export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

/**
 * The shared Prisma client, or null when DATABASE_URL is unset or the
 * client cannot be constructed (e.g. `prisma generate` hasn't run).
 * Never throws.
 */
export async function getDb(): Promise<DbClient | null> {
  if (!isDatabaseConfigured()) return null;
  if (globalForDb.prReviewBotDb !== undefined) {
    return globalForDb.prReviewBotDb;
  }
  globalForDb.prReviewBotDbPromise ??= (async () => {
    try {
      const { PrismaClient } = await import("@prisma/client");
      const client = new PrismaClient() as unknown as DbClient;
      globalForDb.prReviewBotDb = client;
      return client;
    } catch (error) {
      console.error(
        JSON.stringify({
          msg: "db: could not construct Prisma client; continuing without database",
          error: error instanceof Error ? error.message : "unknown error",
        }),
      );
      globalForDb.prReviewBotDb = null;
      return null;
    }
  })();
  return globalForDb.prReviewBotDbPromise;
}
