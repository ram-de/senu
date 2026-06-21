CREATE TYPE "public"."bonus_review_action" AS ENUM('approve_bonus', 'reflag');--> statement-breakpoint
CREATE TYPE "public"."payout_leg" AS ENUM('base', 'bonus');--> statement-breakpoint
ALTER TYPE "public"."payout_state" ADD VALUE 'held' BEFORE 'approved';--> statement-breakpoint
CREATE TABLE "bonus_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"completion_id" uuid NOT NULL,
	"action" "bonus_review_action" NOT NULL,
	"operator" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "leg" "payout_leg" DEFAULT 'base' NOT NULL;--> statement-breakpoint
ALTER TABLE "studies" ADD COLUMN "bonus_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bonus_reviews" ADD CONSTRAINT "bonus_reviews_completion_id_completions_id_fk" FOREIGN KEY ("completion_id") REFERENCES "public"."completions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bonus_reviews_completion_idx" ON "bonus_reviews" USING btree ("completion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_completion_leg_idx" ON "payouts" USING btree ("completion_id","leg");