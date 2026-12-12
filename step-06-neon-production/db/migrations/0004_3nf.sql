-- 0004_3nf.sql
--
-- THIRD NORMAL FORM: no non-key column depends on another non-key column.
--
-- Broken in products by:
--   category   it is a fact about the category, repeated for every product in
--              it. Renaming a category means updating many rows, and a new
--              category cannot exist until some product uses it.
--
-- order_items.unit_price looks like the same mistake (it could be read from
-- products.list_price), but it is not: it is the price charged at the time of
-- the sale, a fact about this order line. It stays as a deliberate copy.
--
-- The fix: a categories table, and products points at it with category_id.

CREATE TABLE public.categories (
  org_id text NOT NULL,
  category_id uuid NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT ON (org_id, category)
  org_id,
  gen_random_uuid(),
  category
FROM products
ORDER BY org_id, category;

ALTER TABLE products ADD COLUMN category_id uuid;

UPDATE products AS p
SET category_id = c.category_id
FROM categories AS c
WHERE c.org_id = p.org_id AND c.name = p.category;

ALTER TABLE products ALTER COLUMN category_id SET NOT NULL;

ALTER TABLE products
  ADD CONSTRAINT products_category_fk
  FOREIGN KEY (org_id, category_id)
  REFERENCES categories (org_id, category_id)
  ON DELETE RESTRICT;

-- The category name now lives once, in categories.
ALTER TABLE products DROP COLUMN category;

-- Final guards: the database refuses bad data from every writer, not only
-- from the tools.
ALTER TABLE products
  ADD CONSTRAINT products_list_price_check CHECK (list_price >= 0);

ALTER TABLE order_items
  ADD CONSTRAINT order_items_quantity_check CHECK (quantity > 0),
  ADD CONSTRAINT order_items_unit_price_check CHECK (unit_price >= 0);

-- Indexes for the questions the tools will ask.
CREATE INDEX orders_customer_idx ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);
