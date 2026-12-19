-- 0002_1nf.sql
--
-- FIRST NORMAL FORM: every cell holds one value, and every row has a key.
--
-- Broken in staging.flat_sales by:
--   product_name  several products in one cell ('Desk Lamp, Notebook Set')
--   category, unit_price, quantity
--                 one value for several products, so they describe the cell,
--                 not one product
--   sheet_row     the spreadsheet row number, not a key for an order line
--
-- The fix: one product per row, keyed by (org_id, order_id, product_name).

CREATE TABLE staging.flat_sales_1nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_name text NOT NULL,
  category text NOT NULL,
  unit_price numeric(10, 2) NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (org_id, order_id, product_name)
);

COMMENT ON TABLE staging.flat_sales_1nf IS
  'The spreadsheet after 1NF: one product per row, keyed by (org_id, order_id, product_name).';

-- A multi-product cell carried only one price and category, so each split row
-- takes its product's own facts from the rows where that product appears
-- alone. (This is also a preview of why a product table is needed.)
WITH catalog AS (
  SELECT DISTINCT ON (org_id, product_name)
    org_id,
    product_name,
    category,
    unit_price
  FROM staging.flat_sales
  WHERE product_name NOT LIKE '%,%'
  ORDER BY org_id, product_name, sheet_row
)
INSERT INTO staging.flat_sales_1nf (
  org_id, order_id, order_date,
  customer_name, customer_email, customer_city,
  product_name, category, unit_price, quantity
)
SELECT
  f.org_id,
  f.order_id,
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  trim(split.product_name),
  COALESCE(c.category, f.category),
  COALESCE(c.unit_price, f.unit_price),
  f.quantity
FROM staging.flat_sales AS f
CROSS JOIN LATERAL regexp_split_to_table(f.product_name, '\s*,\s*') AS split(product_name)
LEFT JOIN catalog AS c
  ON c.org_id = f.org_id AND c.product_name = trim(split.product_name);
