CREATE TABLE "events" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"server_version" bigint DEFAULT nextval('sync_version_seq') NOT NULL,
	"title" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"all_day" boolean NOT NULL,
	"start_at" text NOT NULL,
	"end_at" text NOT NULL,
	"time_zone" text NOT NULL,
	"rrule" text,
	"exdates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recurring_event_id" text,
	"original_start" text,
	"reminders" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"color" text,
	"project_id" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "events_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_sync_idx" ON "events" USING btree ("user_id","server_version");--> statement-breakpoint
CREATE INDEX "events_series_idx" ON "events" USING btree ("user_id","recurring_event_id");--> statement-breakpoint
CREATE INDEX "events_tombstones_idx" ON "events" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
-- Every synced table bumps its server version on write (see 0001_sync_version_trigger.sql).
CREATE TRIGGER events_bump_server_version BEFORE INSERT OR UPDATE ON events FOR EACH ROW EXECUTE FUNCTION bump_server_version();
