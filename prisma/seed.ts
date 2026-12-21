/**
 * Seed labelled demo reviews so a fresh database's dashboard isn't empty.
 *
 * Run AFTER migrating:  npm run db:migrate && npm run db:seed
 *
 * Idempotent: upserts on the same unique (repo, PR, headSha) key the
 * webhook uses, so re-running updates the demo rows instead of
 * duplicating them. Demo rows are recognisable forever by the "(demo)"
 * suffix in repoName — delete them once real reviews exist:
 *   DELETE FROM "Review" WHERE "repoName" LIKE '%(demo)%';
 */
import { PrismaClient } from "@prisma/client";
import { DEMO_REVIEWS } from "../src/lib/demo-data";

const prisma = new PrismaClient();

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set — nothing to seed. See README Phase 5.");
    process.exit(1);
  }
  for (const demo of DEMO_REVIEWS) {
    const data = {
      repoOwner: demo.repoOwner,
      repoName: demo.repoName,
      prNumber: demo.prNumber,
      prTitle: demo.prTitle,
      headSha: demo.headSha,
      summary: demo.summary,
      verdict: demo.verdict,
      source: demo.source,
      model: demo.model ?? null,
      findings: demo.findings,
      missingTests: demo.missingTests,
      positives: demo.positives,
      criticalCount: demo.counts.critical,
      majorCount: demo.counts.major,
      minorCount: demo.counts.minor,
      nitCount: demo.counts.nit,
      commentAction: demo.commentAction,
      commentUrl: demo.commentUrl,
    };
    await prisma.review.upsert({
      where: {
        repoOwner_repoName_prNumber_headSha: {
          repoOwner: demo.repoOwner,
          repoName: demo.repoName,
          prNumber: demo.prNumber,
          headSha: demo.headSha,
        },
      },
      create: data,
      update: data,
    });
    console.log(`seeded demo review: ${demo.repoOwner}/${demo.repoName} #${demo.prNumber}`);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
