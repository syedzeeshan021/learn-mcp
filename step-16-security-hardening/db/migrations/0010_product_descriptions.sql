-- 0010_product_descriptions.sql
--
-- 0009 gave eight sample products a plain sentence, but the seeded catalog
-- also includes Monitor Stand (the product on order ORD-9004). Every sample
-- product needs a description before `npm run embed` can embed it, or a
-- product search can never return it.
--
-- 0009 has already run against existing databases, so do not edit it. Fill
-- only rows that still have no description, which keeps this migration safe
-- to re-run in effect and never overwrites a description a company wrote.

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000001', true);

UPDATE public.products AS p
SET description =
  'A raised stand that holds a computer monitor at a comfortable viewing height.'
WHERE p.org_id = '00000000-0000-0000-0000-000000000001'
  AND p.name = 'Monitor Stand'
  AND p.description IS NULL;
