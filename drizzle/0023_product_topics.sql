-- Free topics per product (any industry): the AI proposes a topic per card and ingestion reuses or
-- creates it. Existing categories keep product_id NULL (organization-wide), so nothing changes for
-- them; new topics created by ingestion carry the product they were found in.
ALTER TABLE "knowledge_categories" ADD COLUMN IF NOT EXISTS "product_id" uuid REFERENCES "products"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "knowledge_categories_product_idx" ON "knowledge_categories" ("organization_id", "product_id");
