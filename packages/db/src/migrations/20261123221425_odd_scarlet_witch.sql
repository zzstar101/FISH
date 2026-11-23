CREATE TABLE "rental_paused_dates" (
	"listing_id" uuid NOT NULL,
	"rental_date" date NOT NULL,
	CONSTRAINT "rental_paused_dates_pk" PRIMARY KEY("listing_id","rental_date")
);
--> statement-breakpoint
ALTER TABLE "rental_paused_dates" ADD CONSTRAINT "rental_paused_dates_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;