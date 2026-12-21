-- CreateTable
CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "repoOwner" TEXT NOT NULL,
    "repoName" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "prTitle" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "model" TEXT,
    "findings" JSONB NOT NULL,
    "missingTests" JSONB NOT NULL,
    "positives" JSONB NOT NULL,
    "criticalCount" INTEGER NOT NULL DEFAULT 0,
    "majorCount" INTEGER NOT NULL DEFAULT 0,
    "minorCount" INTEGER NOT NULL DEFAULT 0,
    "nitCount" INTEGER NOT NULL DEFAULT 0,
    "commentAction" TEXT NOT NULL,
    "commentUrl" TEXT,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: DB-level idempotency — one review per (repo, PR, head SHA)
CREATE UNIQUE INDEX "Review_repoOwner_repoName_prNumber_headSha_key" ON "Review"("repoOwner", "repoName", "prNumber", "headSha");

-- CreateIndex: dashboard reads (newest first, optional repo/verdict filter)
CREATE INDEX "Review_createdAt_idx" ON "Review"("createdAt" DESC);
CREATE INDEX "Review_repoOwner_repoName_createdAt_idx" ON "Review"("repoOwner", "repoName", "createdAt" DESC);
CREATE INDEX "Review_verdict_createdAt_idx" ON "Review"("verdict", "createdAt" DESC);
