-- 0003_2nf.sql
--
-- SECOND NORMAL FORM: every non-key column depends on the whole key, not
-- part of it.
--
-- In staging.flat_sales_1nf the key is (org_id, order_id, product_name), and:
--   order_date, customer_name, customer_email, customer_city
--                    depend on order_id alone (part of the key)
--   category, unit_price (the catalog price)
--                    depend on product_name alone (part of the key)
--   quantity         depends on the whole key
--
-- The fix: give orders, customers and products their own tables, and leave
-- order_items with the facts that belong to one order line.

-- The customer facts, once per customer. The latest order wins when the
-- spreadsheet had an old address on an older line.
CREATE TABLE public.customers (
  org_id text NOT NULL,
  customer_id uuid NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email)
  org_id,
  gen_random_uuid(),
  customer_name,
  customer_email,
  customer_city
FROM staging.flat_sales_1nf
ORDER BY org_id, customer_email, order_date DESC;

-- The order facts, once per order. customer_id points at the customer.
CREATE TABLE public.orders (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_id uuid NOT NULL,
  PRIMARY KEY (org_id, order_id),
  CONSTRAINT orders_customer_fk
    FOREIGN KEY (org_id, customer_id)
    REFERENCES customers (org_id, customer_id)
    ON DELETE RESTRICT
);

INSERT INTO orders (org_id, order_id, order_date, customer_id)
SELECT DISTINCT ON (f.org_id, f.order_id)
  f.org_id,
  f.order_id,
  f.order_date,
  c.customer_id
FROM staging.flat_sales_1nf AS f
JOIN customers AS c
  ON c.org_id = f.org_id AND c.email = f.customer_email
ORDER BY f.org_id, f.order_id, f.order_date;

-- The product facts, once per product. list_price is the catalog price;
-- order_items keeps the price actually charged.
CREATE TABLE public.products (
  org_id text NOT NULL,
  product_id uuid NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  list_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name)
);

INSERT INTO products (org_id, product_id, name, category, list_price)
SELECT DISTINCT ON (org_id, product_name)
  org_id,
  gen_random_uuid(),
  product_name,
  category,
  unit_price
FROM staging.flat_sales_1nf
ORDER BY org_id, product_name;

-- The order lines: quantity and the price charged belong to this order and
-- this product together, so they depend on the whole key.
CREATE TABLE public.order_items (
  org_id text NOT NULL,
  order_id text NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL,
  -- Copied from the catalog at the time of sale ON PURPOSE: a later price
  -- change must not rewrite what the customer was charged.
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (org_id, order_id, product_id),
  CONSTRAINT order_items_order_fk
    FOREIGN KEY (org_id, order_id)
    REFERENCES orders (org_id, order_id)
    ON DELETE RESTRICT,
  CONSTRAINT order_items_product_fk
    FOREIGN KEY (org_id, product_id)
    REFERENCES products (org_id, product_id)
    ON DELETE RESTRICT
);

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT
  f.org_id,
  f.order_id,
  p.product_id,
  f.quantity,
  f.unit_price
FROM staging.flat_sales_1nf AS f
JOIN products AS p
  ON p.org_id = f.org_id AND p.name = f.product_name;
