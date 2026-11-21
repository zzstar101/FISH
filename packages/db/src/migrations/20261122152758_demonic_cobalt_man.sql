CREATE TYPE "public"."rental_order_event_type" AS ENUM('REQUESTED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'EXPIRED', 'TERMS_RECONFIRMED');--> statement-breakpoint
CREATE TYPE "public"."rental_order_status" AS ENUM('REQUESTED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'EXPIRED', 'IN_USE', 'COMPLETED');--> statement-breakpoint
CREATE TABLE "rental_date_occupancies" (
	"listing_id" uuid NOT NULL,
	"rental_date" date NOT NULL,
	"order_id" uuid NOT NULL,
	CONSTRAINT "rental_date_occupancies_pk" PRIMARY KEY("listing_id","rental_date")
);
--> statement-breakpoint
CREATE TABLE "rental_order_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"actor_id" uuid,
	"type" "rental_order_event_type" NOT NULL,
	"terms_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rental_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"listing_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"renter_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"requested_terms_version" integer NOT NULL,
	"status" "rental_order_status" DEFAULT 'REQUESTED' NOT NULL,
	"start_date" date NOT NULL,
	"end_date_exclusive" date NOT NULL,
	"title_snapshot" text NOT NULL,
	"terms_version" integer NOT NULL,
	"daily_price_cents" integer NOT NULL,
	"rent_cents" integer NOT NULL,
	"deposit_cents" integer NOT NULL,
	"rules" text,
	"min_days" integer NOT NULL,
	"max_days" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"first_pickup_confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_orders_renter_request_uq" UNIQUE("renter_id","client_request_id"),
	CONSTRAINT "rental_orders_id_listing_uq" UNIQUE("id","listing_id"),
	CONSTRAINT "rental_orders_distinct_parties" CHECK ("rental_orders"."owner_id" <> "rental_orders"."renter_id"),
	CONSTRAINT "rental_orders_positive_versions" CHECK ("rental_orders"."requested_terms_version" >= 1 AND "rental_orders"."terms_version" >= "rental_orders"."requested_terms_version"),
	CONSTRAINT "rental_orders_duration" CHECK ("rental_orders"."min_days" >= 1
        AND "rental_orders"."max_days" <= 90
        AND "rental_orders"."end_date_exclusive" - "rental_orders"."start_date" BETWEEN "rental_orders"."min_days" AND "rental_orders"."max_days"),
	CONSTRAINT "rental_orders_amounts" CHECK ("rental_orders"."daily_price_cents" >= 0 AND "rental_orders"."deposit_cents" >= 0
        AND "rental_orders"."rent_cents" = "rental_orders"."daily_price_cents"::bigint * ("rental_orders"."end_date_exclusive" - "rental_orders"."start_date")),
	CONSTRAINT "rental_orders_expiry" CHECK ("rental_orders"."expires_at" > "rental_orders"."created_at")
);
--> statement-breakpoint
ALTER TABLE "rental_date_occupancies" ADD CONSTRAINT "rental_date_occupancies_order_listing_fk" FOREIGN KEY ("order_id","listing_id") REFERENCES "public"."rental_orders"("id","listing_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_events" ADD CONSTRAINT "rental_order_events_order_id_rental_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."rental_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_events" ADD CONSTRAINT "rental_order_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_orders" ADD CONSTRAINT "rental_orders_renter_id_users_id_fk" FOREIGN KEY ("renter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rental_date_occupancies_order_idx" ON "rental_date_occupancies" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "rental_order_events_order_id_idx" ON "rental_order_events" USING btree ("order_id","id");--> statement-breakpoint
CREATE INDEX "rental_orders_renter_id_idx" ON "rental_orders" USING btree ("renter_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rental_orders_owner_id_idx" ON "rental_orders" USING btree ("owner_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rental_orders_listing_status_idx" ON "rental_orders" USING btree ("listing_id","status");