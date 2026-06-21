-- Build #4 (payout state machine): the RazorpayX provider-side payout id, set
-- when `created → processing`. Nullable, so safe on existing rows. The state
-- index supports the reconciler's `created` sweep + `processing` poll (build #6).
ALTER TABLE "payouts" ADD COLUMN "provider_ref" text;--> statement-breakpoint
CREATE INDEX "payouts_state_idx" ON "payouts" USING btree ("state");