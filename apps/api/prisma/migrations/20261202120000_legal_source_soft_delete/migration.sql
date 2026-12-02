-- Archive the parent without removing any historical legal-source identity or content.
ALTER TABLE "LegalSource" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "LegalSource_deletedAt_createdAt_idx" ON "LegalSource"("deletedAt", "createdAt");

-- A stale ingestion/update or new version must not resurrect an archived source.
-- The archive service retires all version statuses before marking the parent.
CREATE FUNCTION lcsp_guard_archived_source_version() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "LegalSource" WHERE id = NEW."legalSourceId" AND "deletedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Archived legal source versions are read-only' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "LegalSourceVersion_archived_guard"
BEFORE INSERT OR UPDATE ON "LegalSourceVersion"
FOR EACH ROW EXECUTE FUNCTION lcsp_guard_archived_source_version();
