DROP INDEX "completions_participant_study_idx";--> statement-breakpoint
ALTER TABLE "completions" ADD COLUMN "allow_repeat_participants" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "studies" ADD COLUMN "allow_repeat_participants" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "completions_participant_study_idx" ON "completions" USING btree ("participant_id","study_id") WHERE "completions"."allow_repeat_participants" = false;