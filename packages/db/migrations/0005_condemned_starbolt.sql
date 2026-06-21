-- Study budget cap: the target audience size (number of verified completions
-- Sidira is paying for). NULLABLE — null = uncapped, so this is safe on a
-- non-empty `studies` table (no backfill, no default). `startTask` reserves a
-- slot atomically at token issuance and refuses (`study_full`) once
-- completed + live-issued >= target_completions. Budget (INK) is derived =
-- target_completions x price_paise.
ALTER TABLE "studies" ADD COLUMN "target_completions" integer;
