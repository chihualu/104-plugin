-- Additive migration. Existing bindings, delegation grants and jobs are not rewritten.
CREATE TABLE "LoginSession" (
    "id" UUID PRIMARY KEY,
    "bindingId" INTEGER NOT NULL REFERENCES "UserBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "salaryGrant" UUID,
    "salaryUntil" TIMESTAMP(3),
    "salaryCookies" TEXT
);
CREATE INDEX "LoginSession_bindingId_idx" ON "LoginSession"("bindingId");
CREATE INDEX "LoginSession_expiresAt_idx" ON "LoginSession"("expiresAt");

-- Local development databases may not have these deployment roles.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehr_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "LoginSession" TO ehr_runtime;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehr_backup') THEN
        GRANT SELECT ON "LoginSession" TO ehr_backup;
    END IF;
END
$$;
