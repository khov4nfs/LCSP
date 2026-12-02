-- Archive the parent without removing any historical legal-source identity or content.
ALTER TABLE "LegalSource" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "LegalSource_deletedAt_createdAt_idx" ON "LegalSource"("deletedAt", "createdAt");

-- Serialize admission with the parent archive update. The archive transaction
-- retires all version statuses before marking the parent.
CREATE FUNCTION lcsp_guard_archived_source_version() RETURNS trigger AS $$
BEGIN
  IF NEW."legalSourceId" IS NOT NULL THEN
    PERFORM 1 FROM "LegalSource"
      WHERE id = NEW."legalSourceId" AND "deletedAt" IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Archived legal source versions are read-only' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."legalSourceId" IS DISTINCT FROM NEW."legalSourceId" AND OLD."legalSourceId" IS NOT NULL THEN
      PERFORM 1 FROM "LegalSource"
        WHERE id = OLD."legalSourceId" AND "deletedAt" IS NULL FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Archived legal source versions are read-only' USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "LegalSourceVersion_archived_guard"
BEFORE INSERT OR UPDATE ON "LegalSourceVersion"
FOR EACH ROW EXECUTE FUNCTION lcsp_guard_archived_source_version();
