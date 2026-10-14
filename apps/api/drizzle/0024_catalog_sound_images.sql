ALTER TABLE "catalog_items" ADD COLUMN "image_key" text;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "image_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "image_checksum" text;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "preview_key" text;--> statement-breakpoint
ALTER TABLE "catalog_uploads" ADD COLUMN "kind" text DEFAULT 'file' NOT NULL;--> statement-breakpoint
ALTER TABLE "catalog_uploads" ADD COLUMN "replaced_preview_key" text;