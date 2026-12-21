import { connection } from "next/server";
import { getHealthStatus } from "@/lib/health";

/**
 * GET /api/health — liveness + which integrations are configured.
 * Booleans only; never returns secret values. See src/lib/health.ts.
 *
 * `connection()` opts out of static prerendering: without it, Next.js
 * would bake the env-var booleans in at build time and the endpoint
 * would keep reporting the build environment, not the running one.
 */
export async function GET() {
  await connection();
  return Response.json(getHealthStatus());
}
