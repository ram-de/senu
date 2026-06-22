-- #46: `participant_quality_profiles` and `quality_observations` were both added in
-- migration 0009 (the schema-only quality foundation) and have NEVER been written to
-- before this ticket wired the live emission. So the FK drop/recreate (ON DELETE
-- cascade for DPDP erasure) and the partial-unique index build below run against
-- EMPTY tables at rollout — instant, with no production-lock / table-rewrite concern.
ALTER TABLE "participant_quality_profiles" DROP CONSTRAINT "participant_quality_profiles_participant_id_participants_id_fk";
--> statement-breakpoint
ALTER TABLE "quality_observations" DROP CONSTRAINT "quality_observations_participant_id_participants_id_fk";
--> statement-breakpoint
ALTER TABLE "participant_quality_profiles" ADD CONSTRAINT "participant_quality_profiles_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quality_observations" ADD CONSTRAINT "quality_observations_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quality_observations_completion_dimension_idx" ON "quality_observations" USING btree ("completion_id","dimension") WHERE "quality_observations"."completion_id" IS NOT NULL;