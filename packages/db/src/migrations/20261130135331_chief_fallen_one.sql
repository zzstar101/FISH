ALTER TABLE "ai_polish_requests" ADD COLUMN "kind" text DEFAULT 'POLISH' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_polish_requests" ADD COLUMN "image_count" integer;