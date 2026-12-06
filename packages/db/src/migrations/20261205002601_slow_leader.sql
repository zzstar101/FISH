ALTER TYPE "public"."admin_audit_action" ADD VALUE 'AD_STATUS_CHANGED' BEFORE 'LEGACY_MEDIA_AUDIT_DECISION';--> statement-breakpoint
ALTER TYPE "public"."admin_audit_target_type" ADD VALUE 'NATIVE_AD_SLOT' BEFORE 'LEGACY_MEDIA_AUDIT_ITEM';--> statement-breakpoint
CREATE TABLE "native_ad_slots" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"placement" text NOT NULL,
	"image_object_key" text NOT NULL,
	"title" text NOT NULL,
	"subtitle" text NOT NULL,
	"benefit_text" text NOT NULL,
	"sponsor_label" text NOT NULL,
	"target_url" text NOT NULL,
	"dismissible" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "native_ad_slots_placement" CHECK ("native_ad_slots"."placement" IN ('feed_card', 'hero_slide', 'intent_strip', 'pc_sidebar')),
	CONSTRAINT "native_ad_slots_title_length" CHECK (char_length("native_ad_slots"."title") BETWEEN 1 AND 14),
	CONSTRAINT "native_ad_slots_subtitle_length" CHECK (char_length("native_ad_slots"."subtitle") BETWEEN 1 AND 18),
	CONSTRAINT "native_ad_slots_benefit_length" CHECK (char_length("native_ad_slots"."benefit_text") BETWEEN 1 AND 12),
	CONSTRAINT "native_ad_slots_sponsor_label" CHECK ("native_ad_slots"."sponsor_label" IN ('校内合作 · 推广', '品牌合作', '合作商家', '推广')),
	CONSTRAINT "native_ad_slots_status" CHECK ("native_ad_slots"."status" IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')),
	CONSTRAINT "native_ad_slots_time_order" CHECK ("native_ad_slots"."ends_at" IS NULL OR "native_ad_slots"."starts_at" IS NULL OR "native_ad_slots"."ends_at" > "native_ad_slots"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "user_ad_dismissals" (
	"user_id" uuid NOT NULL,
	"ad_id" uuid NOT NULL,
	"dismissed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_ad_dismissals_user_id_ad_id_pk" PRIMARY KEY("user_id","ad_id")
);
--> statement-breakpoint
ALTER TABLE "native_ad_slots" ADD CONSTRAINT "native_ad_slots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_ad_dismissals" ADD CONSTRAINT "user_ad_dismissals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_ad_dismissals" ADD CONSTRAINT "user_ad_dismissals_ad_id_native_ad_slots_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."native_ad_slots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "native_ad_slots_active_placement_idx" ON "native_ad_slots" USING btree ("placement","priority" DESC NULLS LAST) WHERE status = 'ACTIVE';