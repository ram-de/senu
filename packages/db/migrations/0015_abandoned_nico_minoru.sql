CREATE TABLE "study_specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"study_id" uuid NOT NULL,
	"template_id" text NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "play_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "studies" ADD COLUMN "study_template_id" text;--> statement-breakpoint
ALTER TABLE "studies" ADD COLUMN "current_spec_id" uuid;--> statement-breakpoint
ALTER TABLE "study_specs" ADD CONSTRAINT "study_specs_study_id_studies_id_fk" FOREIGN KEY ("study_id") REFERENCES "public"."studies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "study_specs_study_version_idx" ON "study_specs" USING btree ("study_id","version");--> statement-breakpoint
ALTER TABLE "studies" ADD CONSTRAINT "studies_current_spec_id_study_specs_id_fk" FOREIGN KEY ("current_spec_id") REFERENCES "public"."study_specs"("id") ON DELETE no action ON UPDATE no action;