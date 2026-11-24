-- How a product's training is authored:
--   'cards' = the manager reviews and approves knowledge cards one by one (current flow, every
--             existing product, SouthGenetics included);
--   'plan'  = the manager reviews and publishes the training plan; publishing approves the cards
--             that support it (cards are never reviewed one by one).
-- Optional monthly AI budget per product (USD) for automatic integration and plan generation.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "authoring_mode" text NOT NULL DEFAULT 'cards';
--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT IF EXISTS "products_authoring_mode_chk";
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_authoring_mode_chk" CHECK ("authoring_mode" IN ('cards', 'plan'));
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "monthly_ai_budget_usd" real;
