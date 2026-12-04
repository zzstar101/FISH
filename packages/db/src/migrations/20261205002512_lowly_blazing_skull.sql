CREATE TABLE "user_cosmetic_unlocks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"cosmetic_code" text NOT NULL,
	"unlock_source" text NOT NULL,
	"unlocked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_exp_ledger" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"delta_exp" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"counterparty_user_id" uuid,
	"ref_type" text,
	"ref_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_exp_ledger_delta_nonzero" CHECK ("user_exp_ledger"."delta_exp" <> 0),
	CONSTRAINT "user_exp_ledger_balance_nonnegative" CHECK ("user_exp_ledger"."balance_after" >= 0),
	CONSTRAINT "user_exp_ledger_source_type" CHECK (
    "user_exp_ledger"."source_type" IN ('CAMPUS_VERIFY', 'TX_COMPLETED', 'RENTAL_COMPLETED', 'TX_REVIEW_CREATED',
      'DAILY_CHECKIN', 'CHECKIN_STREAK_BONUS', 'ADMIN_ADJUST', 'BACKFILL')
  )
);
--> statement-breakpoint
CREATE TABLE "user_growth_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"total_exp" integer DEFAULT 0 NOT NULL,
	"tier" smallint DEFAULT 1 NOT NULL,
	"checkin_streak" integer DEFAULT 0 NOT NULL,
	"last_checkin_date" date,
	"equipped_card_skin" text,
	"equipped_avatar_frame" text,
	"equipped_title" text,
	"completed_trade_count" integer DEFAULT 0 NOT NULL,
	"fault_cancel_count" integer DEFAULT 0 NOT NULL,
	"upheld_dispute_count" integer DEFAULT 0 NOT NULL,
	"positive_review_count" integer DEFAULT 0 NOT NULL,
	"total_review_count" integer DEFAULT 0 NOT NULL,
	"fulfillment_rate_bp" integer,
	"credit_level" text DEFAULT 'NEW' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_growth_profiles_exp_nonnegative" CHECK ("user_growth_profiles"."total_exp" >= 0),
	CONSTRAINT "user_growth_profiles_tier_range" CHECK ("user_growth_profiles"."tier" BETWEEN 1 AND 6),
	CONSTRAINT "user_growth_profiles_streak_nonnegative" CHECK ("user_growth_profiles"."checkin_streak" >= 0),
	CONSTRAINT "user_growth_profiles_counts_nonnegative" CHECK (
    "user_growth_profiles"."completed_trade_count" >= 0 AND "user_growth_profiles"."fault_cancel_count" >= 0
    AND "user_growth_profiles"."upheld_dispute_count" >= 0 AND "user_growth_profiles"."positive_review_count" >= 0
    AND "user_growth_profiles"."total_review_count" >= 0
  ),
	CONSTRAINT "user_growth_profiles_fulfillment_range" CHECK ("user_growth_profiles"."fulfillment_rate_bp" BETWEEN 0 AND 10000),
	CONSTRAINT "user_growth_profiles_credit_level" CHECK (
    "user_growth_profiles"."credit_level" IN ('NEW', 'NORMAL', 'GOOD', 'HIGH', 'EXCELLENT', 'RESTRICTED')
  ),
	CONSTRAINT "user_growth_profiles_reviews_consistent" CHECK ("user_growth_profiles"."positive_review_count" <= "user_growth_profiles"."total_review_count"),
	CONSTRAINT "user_growth_profiles_checkin_consistent" CHECK (("user_growth_profiles"."checkin_streak" = 0) = ("user_growth_profiles"."last_checkin_date" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "cancelled_by" uuid;--> statement-breakpoint
ALTER TABLE "user_cosmetic_unlocks" ADD CONSTRAINT "user_cosmetic_unlocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_exp_ledger" ADD CONSTRAINT "user_exp_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_exp_ledger" ADD CONSTRAINT "user_exp_ledger_counterparty_user_id_users_id_fk" FOREIGN KEY ("counterparty_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_growth_profiles" ADD CONSTRAINT "user_growth_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_cosmetic_unlocks_user_code_uq" ON "user_cosmetic_unlocks" USING btree ("user_id","cosmetic_code");--> statement-breakpoint
CREATE UNIQUE INDEX "user_exp_ledger_idempotency_uq" ON "user_exp_ledger" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "user_exp_ledger_user_created_idx" ON "user_exp_ledger" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "user_exp_ledger_pair_month_idx" ON "user_exp_ledger" USING btree ("user_id","counterparty_user_id","source_type","created_at") WHERE "user_exp_ledger"."counterparty_user_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_growth_completed_buyer_idx" ON "transactions" USING btree ("buyer_id","completed_at") WHERE "transactions"."status" = 'COMPLETED';--> statement-breakpoint
CREATE INDEX "transactions_growth_completed_seller_idx" ON "transactions" USING btree ("seller_id","completed_at") WHERE "transactions"."status" = 'COMPLETED';--> statement-breakpoint
CREATE INDEX "transactions_growth_cancelled_by_idx" ON "transactions" USING btree ("cancelled_by") WHERE "transactions"."status" = 'CANCELLED' AND "transactions"."cancelled_by" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_cancelled_by_requires_cancelled" CHECK ("transactions"."cancelled_by" IS NULL OR "transactions"."status" = 'CANCELLED');