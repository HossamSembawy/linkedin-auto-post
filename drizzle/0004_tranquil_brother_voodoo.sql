ALTER TABLE "linkedin_credentials" ADD COLUMN "invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "slots" ADD COLUMN "linkedin_post_id" text;--> statement-breakpoint
ALTER TABLE "slots" ADD COLUMN "published_at" timestamp with time zone;