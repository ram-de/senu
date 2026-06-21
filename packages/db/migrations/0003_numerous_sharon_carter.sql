-- Add participant-facing `title` and per-completion `price_paise` to studies.
-- Safe on a non-empty table (codex P1): add NOT NULL with a transient DEFAULT so
-- any pre-existing rows backfill, then DROP the default so new inserts must
-- supply a value. Final column state (NOT NULL, no default) matches the schema
-- snapshot, so this introduces no drift.
ALTER TABLE "studies" ADD COLUMN "title" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "studies" ALTER COLUMN "title" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "studies" ADD COLUMN "price_paise" bigint NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE "studies" ALTER COLUMN "price_paise" DROP DEFAULT;
