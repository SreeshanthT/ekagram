CREATE TABLE "calendar_links" (
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"local_id" text NOT NULL,
	"google_id" text NOT NULL,
	"etag" text,
	"synced_version" bigint,
	CONSTRAINT "calendar_links_user_id_kind_local_id_pk" PRIMARY KEY("user_id","kind","local_id")
);
--> statement-breakpoint
CREATE TABLE "calendar_skips" (
	"user_id" text NOT NULL,
	"google_id" text NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "calendar_skips_user_id_google_id_pk" PRIMARY KEY("user_id","google_id")
);
--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "next_sync_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "sync_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "calendar_time_zone" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "events_sync_token" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "tasks_calendar_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "tasks_sync_token" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "events_cursor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "tasks_cursor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "watch_channel_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "watch_resource_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD COLUMN "watch_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_links" ADD CONSTRAINT "calendar_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_skips" ADD CONSTRAINT "calendar_skips_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_links_google_idx" ON "calendar_links" USING btree ("user_id","kind","google_id");