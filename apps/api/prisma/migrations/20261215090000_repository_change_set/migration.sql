-- Immutable commit-to-commit change set. An incomplete result is stored as well so a plan can pin it.
-- The empty-string prefix means "no source path prefix", which keeps the composite key unique without NULLs.
CREATE TABLE "RepositoryChangeSet" (
  "id" UUID NOT NULL,
  "digest" TEXT NOT NULL,
  "repositoryKey" TEXT NOT NULL,
  "baseCommit" TEXT NOT NULL,
  "targetCommit" TEXT NOT NULL,
  "sourcePathPrefix" TEXT NOT NULL DEFAULT '',
  "payload" JSONB NOT NULL,
  "complete" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RepositoryChangeSet_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RepositoryChangeSet_digest_key" ON "RepositoryChangeSet"("digest");
CREATE UNIQUE INDEX "RepositoryChangeSet_commit_range_key"
  ON "RepositoryChangeSet"("repositoryKey", "baseCommit", "targetCommit", "sourcePathPrefix");
