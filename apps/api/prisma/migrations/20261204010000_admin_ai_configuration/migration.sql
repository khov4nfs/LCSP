-- System AI configuration is separate from the nine financial tables. Keys inside data are encrypted before insertion.
CREATE TABLE "AiConfiguration" (
  "id" TEXT PRIMARY KEY,
  "version" INTEGER NOT NULL DEFAULT 1,
  "data" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
