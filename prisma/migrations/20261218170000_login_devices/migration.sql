-- Preserve active sessions from the previous schema. Never derive any device
-- identifier from the JWT or expose the bearer session identifier to the UI.
CREATE TABLE "LoginDevice" (
    "deviceHash" TEXT PRIMARY KEY,
    "bindingId" INTEGER NOT NULL REFERENCES "UserBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "lastLoginAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "LoginDevice_bindingId_idx" ON "LoginDevice"("bindingId");
CREATE INDEX "LoginDevice_lastLoginAt_idx" ON "LoginDevice"("lastLoginAt");
ALTER TABLE "LoginSession"
    ADD COLUMN "publicId" UUID NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN "deviceHash" TEXT REFERENCES "LoginDevice"("deviceHash") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD COLUMN "deviceLabel" TEXT NOT NULL DEFAULT '舊版登入',
    ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "newDevice" BOOLEAN NOT NULL DEFAULT false;
UPDATE "LoginSession"
SET "createdAt" = "expiresAt" - INTERVAL '12 hours',
    "lastSeenAt" = "expiresAt" - INTERVAL '12 hours'
WHERE "deviceHash" IS NULL;
CREATE UNIQUE INDEX "LoginSession_publicId_key" ON "LoginSession"("publicId");
CREATE UNIQUE INDEX "LoginSession_deviceHash_key" ON "LoginSession"("deviceHash");

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehr_runtime') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "LoginDevice" TO ehr_runtime;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehr_backup') THEN
        GRANT SELECT ON "LoginDevice" TO ehr_backup;
    END IF;
END
$$;
