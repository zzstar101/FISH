CREATE TYPE "public"."invitation_channel" AS ENUM('CODE', 'LINK');--> statement-breakpoint
CREATE TYPE "public"."invitation_status" AS ENUM('BOUND', 'QUALIFIED');--> statement-breakpoint
CREATE TABLE "user_invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"inviter_id" uuid NOT NULL,
	"invitee_id" uuid NOT NULL,
	"invite_code" text NOT NULL,
	"channel" "invitation_channel" NOT NULL,
	"status" "invitation_status" DEFAULT 'BOUND' NOT NULL,
	"qualified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_invitations_no_self_invite" CHECK ("user_invitations"."inviter_id" <> "user_invitations"."invitee_id"),
	CONSTRAINT "user_invitations_qualified_consistent" CHECK (("user_invitations"."status" = 'QUALIFIED') = ("user_invitations"."qualified_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "user_invite_codes" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_invite_codes_code_format" CHECK ("user_invite_codes"."code" ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$')
);
--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_inviter_id_users_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invitations" ADD CONSTRAINT "user_invitations_invitee_id_users_id_fk" FOREIGN KEY ("invitee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_invite_codes" ADD CONSTRAINT "user_invite_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_invitations_invitee_uq" ON "user_invitations" USING btree ("invitee_id");--> statement-breakpoint
CREATE INDEX "user_invitations_inviter_created_idx" ON "user_invitations" USING btree ("inviter_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "user_invite_codes_code_uq" ON "user_invite_codes" USING btree ("code");