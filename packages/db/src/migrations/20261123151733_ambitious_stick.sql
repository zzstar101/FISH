CREATE TYPE "public"."rental_dispute_resolution" AS ENUM('UPHELD', 'DISMISSED', 'INCONCLUSIVE');--> statement-breakpoint
CREATE TYPE "public"."rental_dispute_status" AS ENUM('PENDING', 'RESOLVED', 'WITHDRAWN');--> statement-breakpoint
CREATE TYPE "public"."rental_dispute_type" AS ENUM('ITEM_DAMAGE', 'ITEM_LOST', 'DEPOSIT_DISPUTE', 'OTHER');--> statement-breakpoint
ALTER TYPE "public"."admin_audit_action" ADD VALUE 'RENTAL_DISPUTE_DECISION' BEFORE 'LEGACY_MEDIA_AUDIT_DECISION';--> statement-breakpoint
ALTER TYPE "public"."admin_audit_action" ADD VALUE 'RENTAL_EVIDENCE_VIEWED' BEFORE 'LEGACY_MEDIA_AUDIT_DECISION';--> statement-breakpoint
ALTER TYPE "public"."admin_audit_action" ADD VALUE 'RENTAL_ORDER_OVERRIDE' BEFORE 'LEGACY_MEDIA_AUDIT_DECISION';--> statement-breakpoint
ALTER TYPE "public"."admin_audit_target_type" ADD VALUE 'RENTAL_DISPUTE';--> statement-breakpoint
CREATE TABLE "rental_dispute_attachments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"dispute_id" uuid NOT NULL,
	"uploader_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"content_digest" text NOT NULL,
	"object_removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_dispute_attachments_size_positive" CHECK ("rental_dispute_attachments"."size_bytes" > 0),
	CONSTRAINT "rental_dispute_attachments_size_max" CHECK ("rental_dispute_attachments"."size_bytes" <= 5242880),
	CONSTRAINT "rental_dispute_attachments_dimensions_positive" CHECK ("rental_dispute_attachments"."width" > 0 AND "rental_dispute_attachments"."height" > 0),
	CONSTRAINT "rental_dispute_attachments_key_prefix" CHECK ("rental_dispute_attachments"."object_key" LIKE 'rental-dispute-media/%'),
	CONSTRAINT "rental_dispute_attachments_digest_sha256" CHECK ("rental_dispute_attachments"."content_digest" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "rental_dispute_attachments_mime_allowed" CHECK ("rental_dispute_attachments"."mime_type" IN ('image/jpeg','image/png','image/webp'))
);
--> statement-breakpoint
CREATE TABLE "rental_dispute_evidence_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"dispute_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rental_disputes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"initiator_id" uuid NOT NULL,
	"respondent_id" uuid NOT NULL,
	"type" "rental_dispute_type" NOT NULL,
	"detail_text" text,
	"status" "rental_dispute_status" DEFAULT 'PENDING' NOT NULL,
	"resolution" "rental_dispute_resolution",
	"resolution_note" text,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_disputes_parties_differ" CHECK ("rental_disputes"."initiator_id" <> "rental_disputes"."respondent_id"),
	CONSTRAINT "rental_disputes_other_requires_detail" CHECK ("rental_disputes"."type" <> 'OTHER'
        OR ("rental_disputes"."detail_text" IS NOT NULL AND length(btrim("rental_disputes"."detail_text")) > 0)),
	CONSTRAINT "rental_disputes_resolution_matches_status" CHECK (("rental_disputes"."status" = 'RESOLVED') = ("rental_disputes"."resolution" IS NOT NULL)
        AND ("rental_disputes"."status" = 'RESOLVED') = ("rental_disputes"."resolution_note" IS NOT NULL)
        AND ("rental_disputes"."status" = 'RESOLVED') = ("rental_disputes"."handled_by" IS NOT NULL)
        AND ("rental_disputes"."status" = 'RESOLVED') = ("rental_disputes"."handled_at" IS NOT NULL)),
	CONSTRAINT "rental_disputes_withdrawn_at_matches_status" CHECK (("rental_disputes"."status" = 'WITHDRAWN') = ("rental_disputes"."withdrawn_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "rental_dispute_attachments" ADD CONSTRAINT "rental_dispute_attachments_dispute_id_rental_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."rental_disputes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_dispute_attachments" ADD CONSTRAINT "rental_dispute_attachments_uploader_id_users_id_fk" FOREIGN KEY ("uploader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_dispute_evidence_messages" ADD CONSTRAINT "rental_dispute_evidence_messages_dispute_id_rental_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."rental_disputes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_dispute_evidence_messages" ADD CONSTRAINT "rental_dispute_evidence_messages_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_dispute_evidence_messages" ADD CONSTRAINT "rental_dispute_evidence_messages_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_disputes" ADD CONSTRAINT "rental_disputes_order_id_rental_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_disputes" ADD CONSTRAINT "rental_disputes_initiator_id_users_id_fk" FOREIGN KEY ("initiator_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_disputes" ADD CONSTRAINT "rental_disputes_respondent_id_users_id_fk" FOREIGN KEY ("respondent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_disputes" ADD CONSTRAINT "rental_disputes_handled_by_users_id_fk" FOREIGN KEY ("handled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rental_dispute_attachments_object_key_uq" ON "rental_dispute_attachments" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "rental_dispute_attachments_dispute_created_idx" ON "rental_dispute_attachments" USING btree ("dispute_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_dispute_evidence_dispute_message_uq" ON "rental_dispute_evidence_messages" USING btree ("dispute_id","message_id");--> statement-breakpoint
CREATE INDEX "rental_dispute_evidence_dispute_created_idx" ON "rental_dispute_evidence_messages" USING btree ("dispute_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "rental_disputes_pending_order_initiator_uq" ON "rental_disputes" USING btree ("order_id","initiator_id") WHERE "rental_disputes"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "rental_disputes_initiator_created_idx" ON "rental_disputes" USING btree ("initiator_id","created_at","id");--> statement-breakpoint
CREATE INDEX "rental_disputes_respondent_created_idx" ON "rental_disputes" USING btree ("respondent_id","created_at","id");--> statement-breakpoint
CREATE INDEX "rental_disputes_status_created_idx" ON "rental_disputes" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "rental_disputes_order_idx" ON "rental_disputes" USING btree ("order_id");