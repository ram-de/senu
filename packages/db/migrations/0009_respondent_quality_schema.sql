CREATE TYPE "public"."quality_dimension" AS ENUM('identity_confidence', 'protocol_adherence', 'attentive_deliberateness', 'language_comfort_ta', 'language_comfort_en', 'expressive_richness', 'local_context_salience', 'reliability', 'device_session_stability', 'experimental_neutrality');--> statement-breakpoint
CREATE TABLE "participant_quality_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"dimension" "quality_dimension" NOT NULL,
	"mean" double precision DEFAULT 0.5 NOT NULL,
	"confidence" double precision DEFAULT 0 NOT NULL,
	"alpha" double precision DEFAULT 1 NOT NULL,
	"beta" double precision DEFAULT 1 NOT NULL,
	"trait_mean" double precision,
	"recent_mean" double precision,
	"last_observed_at" timestamp with time zone,
	"source_mix" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quality_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"study_id" uuid,
	"attempt_id" uuid,
	"completion_id" uuid,
	"dimension" "quality_dimension" NOT NULL,
	"signal_kind" text NOT NULL,
	"value" double precision NOT NULL,
	"weight" double precision NOT NULL,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "study_targeting_specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"study_id" uuid NOT NULL,
	"spec_version" integer NOT NULL,
	"quality_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"minimums" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quotas" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exploration_rate" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "participant_quality_profiles" ADD CONSTRAINT "participant_quality_profiles_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_observations" ADD CONSTRAINT "quality_observations_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_observations" ADD CONSTRAINT "quality_observations_study_id_studies_id_fk" FOREIGN KEY ("study_id") REFERENCES "public"."studies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "study_targeting_specs" ADD CONSTRAINT "study_targeting_specs_study_id_studies_id_fk" FOREIGN KEY ("study_id") REFERENCES "public"."studies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "participant_quality_profiles_participant_dimension_idx" ON "participant_quality_profiles" USING btree ("participant_id","dimension");--> statement-breakpoint
CREATE INDEX "quality_observations_participant_dimension_idx" ON "quality_observations" USING btree ("participant_id","dimension");--> statement-breakpoint
CREATE INDEX "quality_observations_observed_at_idx" ON "quality_observations" USING btree ("observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "study_targeting_specs_study_version_idx" ON "study_targeting_specs" USING btree ("study_id","spec_version");