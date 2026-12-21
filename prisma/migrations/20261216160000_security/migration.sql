ALTER TABLE "Delegation" ADD COLUMN "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- Preserve the permissions of previously granted delegations only.
UPDATE "Delegation" SET "scopes" = ARRAY['checkin','attendance','audit','schedule'] WHERE active;
CREATE TABLE "LegacyEnvelope" ("bindingId" INTEGER PRIMARY KEY, "sealed" TEXT NOT NULL);
