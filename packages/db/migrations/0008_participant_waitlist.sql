CREATE TYPE "public"."admission_status" AS ENUM('admitted', 'waitlisted');--> statement-breakpoint
CREATE TABLE "app_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"participant_cap" integer DEFAULT 200 NOT NULL,
	"auto_admit_enabled" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "admission_status" "admission_status" DEFAULT 'admitted' NOT NULL;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "admitted_at" timestamp with time zone;--> statement-breakpoint
-- Issue #42 backfill: every existing participant predates the cap and was
-- admitted at signup, so stamp their admitted_at = created_at (admission_status
-- already defaulted to 'admitted' above). Additive + idempotent.
UPDATE "participants" SET "admitted_at" = "created_at" WHERE "admitted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "participants_admission_created_idx" ON "participants" USING btree ("admission_status","created_at");