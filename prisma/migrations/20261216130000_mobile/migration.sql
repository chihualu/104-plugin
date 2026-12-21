ALTER TABLE "ScheduledTask" ADD COLUMN "kind" TEXT, ADD COLUMN "actorId" INTEGER, ADD COLUMN "cancelledBy" INTEGER, ADD COLUMN "triggeredAt" TIMESTAMP(3);
CREATE TABLE "PushDevice" ("id" SERIAL PRIMARY KEY, "owner" INTEGER NOT NULL, "endpoint" TEXT NOT NULL UNIQUE, "keys" JSONB NOT NULL, "label" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE INDEX "PushDevice_owner_idx" ON "PushDevice"("owner");
CREATE TABLE "Notice" ("id" SERIAL PRIMARY KEY, "owner" INTEGER NOT NULL, "event" TEXT NOT NULL, "channel" TEXT NOT NULL, "outcome" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "Notice_owner_createdAt_idx" ON "Notice"("owner","createdAt");
CREATE TABLE "NoticePreference" ("owner" INTEGER PRIMARY KEY, "channels" JSONB NOT NULL);
