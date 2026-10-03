CREATE TABLE "notes" (
	"user_id" text NOT NULL,
	"id" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	"server_version" bigint DEFAULT nextval('sync_version_seq') NOT NULL,
	"kind" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"color" text,
	"pinned" boolean DEFAULT false NOT NULL,
	"task_id" text,
	"event_id" text,
	"sort_order" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "notes_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notes_sync_idx" ON "notes" USING btree ("user_id","server_version");--> statement-breakpoint
CREATE INDEX "notes_tombstones_idx" ON "notes" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
-- Every synced table bumps its server version on write (see 0001_sync_version_trigger.sql).
CREATE TRIGGER notes_bump_server_version BEFORE INSERT OR UPDATE ON notes FOR EACH ROW EXECUTE FUNCTION bump_server_version();
