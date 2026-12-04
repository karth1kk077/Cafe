-- Hide integration-test catalog entries while preserving their order history.
WITH fixture_categories AS (
  SELECT category."id"
  FROM "MenuCategory" AS category
  WHERE category."name" ~ '^TestCat-[0-9]+$'
    AND EXISTS (
      SELECT 1 FROM "MenuItem" AS item
      WHERE item."categoryId" = category."id" AND item."name" = 'Test Latte'
    )
    AND NOT EXISTS (
      SELECT 1 FROM "MenuItem" AS item
      WHERE item."categoryId" = category."id" AND item."name" <> 'Test Latte'
    )
), disabled_items AS (
  UPDATE "MenuItem"
  SET "isAvailable" = false, "updatedAt" = CURRENT_TIMESTAMP
  WHERE "categoryId" IN (SELECT "id" FROM fixture_categories) AND "isAvailable"
)
UPDATE "MenuCategory"
SET "isActive" = false, "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "id" FROM fixture_categories) AND "isActive";
