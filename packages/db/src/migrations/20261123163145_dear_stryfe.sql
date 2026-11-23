CREATE TYPE "public"."rental_reminder_kind" AS ENUM('RETURN_DUE', 'RETURN_OVERDUE');--> statement-breakpoint
CREATE TABLE "rental_order_reminders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "rental_reminder_kind" NOT NULL,
	"reminder_date" date NOT NULL,
	"recipient_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rental_order_reminders_dedup_uq" UNIQUE("order_id","kind","reminder_date","recipient_id")
);
--> statement-breakpoint
ALTER TABLE "rental_order_reminders" ADD CONSTRAINT "rental_order_reminders_order_id_rental_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."rental_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rental_order_reminders" ADD CONSTRAINT "rental_order_reminders_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rental_order_reminders_order_idx" ON "rental_order_reminders" USING btree ("order_id","reminder_date");