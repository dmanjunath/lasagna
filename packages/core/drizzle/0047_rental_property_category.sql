-- Money spent on a rental property is that property's cost, netted against its
-- rent, not household spending (packages/api/src/lib/monthly-spend.ts). New
-- households are seeded with a "Rental property" group and category already
-- (DEFAULT_TAXONOMY). This adds them for existing households.
--
-- Data only, no schema change. It only inserts the group and the category a
-- household is missing: no transaction, rule or existing category changes.
-- Safe to run more than once.
INSERT INTO "category_groups" ("tenant_id", "name", "type", "system_key", "sort_order")
SELECT t."id", 'Rental property', 'expense', 'rental_property', 25
FROM "tenants" AS t
WHERE EXISTS (SELECT 1 FROM "category_groups" AS g WHERE g."tenant_id" = t."id")
ON CONFLICT ("tenant_id", "system_key") DO NOTHING;
--> statement-breakpoint
INSERT INTO "categories" ("tenant_id", "group_id", "name", "system_key", "sort_order")
SELECT g."tenant_id", g."id", 'Rental property', 'rental_property', 0
FROM "category_groups" AS g
WHERE g."system_key" = 'rental_property'
ON CONFLICT ("tenant_id", "system_key") DO NOTHING;
