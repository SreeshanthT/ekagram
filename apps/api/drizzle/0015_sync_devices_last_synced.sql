ALTER TABLE "sync_devices" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
-- Devices already in use start from when their sign-in was last used (refreshed daily), so ones
-- abandoned before this release free their places now rather than a week later.
UPDATE "sync_devices" SET "last_synced_at" = "sessions"."updated_at" FROM "sessions" WHERE "sessions"."id" = "sync_devices"."session_id";
