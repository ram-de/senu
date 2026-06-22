CREATE TYPE "public"."notification_state" AS ENUM('pending', 'sending', 'sent', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"study_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"template" text NOT NULL,
	"state" "notification_state" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"claim_token" text
);
--> statement-breakpoint
ALTER TABLE "consents" ADD COLUMN "whatsapp_alerts_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "consents" ADD COLUMN "whatsapp_alerts_consent_version" text;--> statement-breakpoint
ALTER TABLE "consents" ADD COLUMN "whatsapp_alerts_withdrawn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "alert_phone_e164_enc" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_study_id_studies_id_fk" FOREIGN KEY ("study_id") REFERENCES "public"."studies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_participant_study_channel_idx" ON "notifications" USING btree ("participant_id","study_id","channel");--> statement-breakpoint
CREATE INDEX "notifications_state_idx" ON "notifications" USING btree ("state");--> statement-breakpoint
CREATE UNIQUE INDEX "consents_participant_id_idx" ON "consents" USING btree ("participant_id");