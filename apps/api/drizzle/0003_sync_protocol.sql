CREATE TABLE "sync_mutations" (
	"user_id" text NOT NULL,
	"mutation_id" text NOT NULL,
	"status" text NOT NULL,
	"version" bigint,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_mutations_user_id_mutation_id_pk" PRIMARY KEY("user_id","mutation_id")
);
--> statement-breakpoint
CREATE TABLE "sync_watermarks" (
	"user_id" text PRIMARY KEY NOT NULL,
	"purged_version" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sync_mutations" ADD CONSTRAINT "sync_mutations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_watermarks" ADD CONSTRAINT "sync_watermarks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_mutations_created_idx" ON "sync_mutations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "focus_sessions_tombstones_idx" ON "focus_sessions" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "projects_tombstones_idx" ON "projects" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "saved_filters_tombstones_idx" ON "saved_filters" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "tasks_tombstones_idx" ON "tasks" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;