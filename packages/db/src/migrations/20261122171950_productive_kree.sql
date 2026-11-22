CREATE TYPE "public"."rental_handover_phase" AS ENUM('PICKUP', 'RETURN');--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'PICKUP_CONFIRMED';--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'PICKUP_COMPLETED';--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'PICKUP_BLOCKED';--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'RETURN_STARTED';--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'RETURN_CONFIRMED';--> statement-breakpoint
ALTER TYPE "public"."rental_order_event_type" ADD VALUE 'RETURN_COMPLETED';--> statement-breakpoint
CREATE TABLE "rental_handover_confirmations" (
	"order_id" uuid NOT NULL,
	"phase" "rental_handover_phase" NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_handover_confirmations_pk" PRIMARY KEY("order_id","phase","actor_id")
);
--> statement-breakpoint
CREATE TABLE "rental_handover_evidence" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"phase" "rental_handover_phase" NOT NULL,
	"uploader_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"content_digest" text NOT NULL,
	"uploaded_at" timestamp with time zone,
	"cleanup_requested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_handover_evidence_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "rental_handover_evidence_digest_format" CHECK ("rental_handover_evidence"."content_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "rental_handover_evidence_mime" CHECK ("rental_handover_evidence"."mime_type" IN ('image/jpeg','image/png','image/webp')),
	CONSTRAINT "rental_handover_evidence_size" CHECK ("rental_handover_evidence"."size_bytes" BETWEEN 1 AND 5242880),
	CONSTRAINT "rental_handover_evidence_cleanup_state" CHECK ("rental_handover_evidence"."uploaded_at" IS NULL OR "rental_handover_evidence"."cleanup_requested_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "rental_order_events" ADD COLUMN "blocked_by_order_id" uuid;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "return_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD COLUMN "returned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rental_handover_confirmations" ADD CONSTRAINT "rental_handover_confirmations_order_id_rental_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_handover_confirmations" ADD CONSTRAINT "rental_handover_confirmations_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_handover_evidence" ADD CONSTRAINT "rental_handover_evidence_order_id_rental_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_handover_evidence" ADD CONSTRAINT "rental_handover_evidence_uploader_id_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rental_handover_evidence_digest_uq" ON "rental_handover_evidence" USING btree ("order_id","phase","uploader_id","content_digest") WHERE "rental_handover_evidence"."uploaded_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "rental_order_events" ADD CONSTRAINT "rental_order_events_blocked_by_order_id_rental_orders_id_fk" FOREIGN KEY ("blocked_by_order_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rental_orders_item_in_custody_uq" ON "rental_orders" USING btree ("listing_id") WHERE "rental_orders"."first_pickup_confirmed_at" IS NOT NULL AND "rental_orders"."returned_at" IS NULL;--> statement-breakpoint
ALTER TABLE "rental_order_events" ADD CONSTRAINT "rental_order_events_pickup_block_uq" UNIQUE("order_id","blocked_by_order_id");--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_handover_chronology" CHECK (
      ("rental_orders"."return_started_at" IS NULL OR ("rental_orders"."first_pickup_confirmed_at" IS NOT NULL AND "rental_orders"."return_started_at" >= "rental_orders"."first_pickup_confirmed_at"))
      AND ("rental_orders"."returned_at" IS NULL OR ("rental_orders"."return_started_at" IS NOT NULL AND "rental_orders"."returned_at" >= "rental_orders"."return_started_at"))
    );