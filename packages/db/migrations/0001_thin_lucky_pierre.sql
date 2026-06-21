ALTER TABLE "completions" ADD COLUMN "participant_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "completions" ADD COLUMN "study_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "completions" ADD COLUMN "device_fingerprint" text;--> statement-breakpoint
ALTER TABLE "completions" ADD COLUMN "token" text NOT NULL;--> statement-breakpoint
ALTER TABLE "completions" ADD CONSTRAINT "completions_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "completions" ADD CONSTRAINT "completions_study_id_studies_id_fk" FOREIGN KEY ("study_id") REFERENCES "public"."studies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "completions_participant_study_idx" ON "completions" USING btree ("participant_id","study_id");--> statement-breakpoint
CREATE INDEX "completions_device_study_idx" ON "completions" USING btree ("device_fingerprint","study_id");--> statement-breakpoint
ALTER TABLE "participants" ADD CONSTRAINT "participants_upi_vpa_hash_unique" UNIQUE("upi_vpa_hash");