-- 0001_staging.sql
--
-- The sales history exactly as it arrived: a spreadsheet with one row per
-- order line, the customer's and the product's details repeated on every row,
-- and a few cells holding more than one product.
--
-- This is deliberately messy. The next migrations take it through 1NF, 2NF
-- and 3NF; nothing here is the final design.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  -- The spreadsheet's row number. It is not a business key: the same order
  -- line can appear twice, and one row can hold several products.
  sheet_row bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- The company that owns the row (the tenant from step 4).
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  -- Repeated on every line of the same customer's order.
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  -- Repeated on every line of the same product, and sometimes several
  -- products in one cell: 'Desk Lamp, Notebook Set'.
  product_name text NOT NULL,
  category text NOT NULL,
  unit_price numeric(10, 2) NOT NULL,
  quantity integer NOT NULL
);

COMMENT ON TABLE staging.flat_sales IS
  'The raw sales spreadsheet: one row per order line, with customer and product facts repeated. The demo company owns it: 00000000-0000-0000-0000-000000000001.';

-- A year of sales (2025) for the demo company: 80 orders, 3 lines each.
-- Deterministic on purpose, so every database gets exactly the same data.
WITH customers (idx, name, email, city) AS (
  VALUES
    (1,  'Ayesha Khan',   'ayesha.khan@example.com',   'Karachi'),
    (2,  'Bilal Ahmed',   'bilal.ahmed@example.com',   'Lahore'),
    (3,  'Sana Malik',    'sana.malik@example.com',    'Islamabad'),
    (4,  'Usman Ali',     'usman.ali@example.com',     'Karachi'),
    (5,  'Hina Shah',     'hina.shah@example.com',     'Faisalabad'),
    (6,  'Omar Farooq',   'omar.farooq@example.com',   'Lahore'),
    (7,  'Zara Iqbal',    'zara.iqbal@example.com',    'Multan'),
    (8,  'Imran Qureshi', 'imran.qureshi@example.com', 'Peshawar'),
    (9,  'Nida Aslam',    'nida.aslam@example.com',    'Islamabad'),
    (10, 'Faisal Raza',   'faisal.raza@example.com',   'Quetta')
),
products (idx, name, category, price) AS (
  VALUES
    (1, 'Ergonomic Chair',            'Furniture',   42500.00),
    (2, 'Standing Desk',              'Furniture',   68000.00),
    (3, 'Desk Lamp',                  'Lighting',     3200.00),
    (4, 'Wireless Keyboard',          'Electronics',  5500.00),
    (5, 'Noise-Cancelling Headphones', 'Electronics', 18900.00),
    (6, 'Filing Cabinet',             'Furniture',   21500.00),
    (7, 'Notebook Set',               'Stationery',    850.00),
    (8, 'Whiteboard',                 'Office',       7400.00)
)
INSERT INTO staging.flat_sales (
  org_id, order_id, order_date,
  customer_name, customer_email, customer_city,
  product_name, category, unit_price, quantity
)
SELECT
  '00000000-0000-0000-0000-000000000001',
  -- Every 3 consecutive lines belong to one order.
  'ORD-' || lpad(((g - 1) / 3 + 1)::text, 4, '0'),
  -- One date per order, spread across 2025.
  date '2025-01-01' + (((g - 1) / 3) * 365 / 80)::int,
  c.name,
  c.email,
  c.city,
  p.name,
  p.category,
  p.price,
  1 + (g % 4)
FROM generate_series(1, 240) AS g
JOIN customers c ON c.idx = 1 + ((g - 1) / 3) % 10
JOIN products p ON p.idx = 1 + (g % 8);

-- Three rows with several products in one cell: a first normal form violation.
INSERT INTO staging.flat_sales (
  org_id, order_id, order_date,
  customer_name, customer_email, customer_city,
  product_name, category, unit_price, quantity
) VALUES
  ('00000000-0000-0000-0000-000000000001', 'ORD-9001', '2025-06-15',
   'Ayesha Khan', 'ayesha.khan@example.com', 'Karachi',
   'Desk Lamp, Notebook Set', 'Lighting', 3200.00, 2),
  ('00000000-0000-0000-0000-000000000001', 'ORD-9002', '2025-08-03',
   'Bilal Ahmed', 'bilal.ahmed@example.com', 'Lahore',
   'Wireless Keyboard, Whiteboard', 'Electronics', 5500.00, 1),
  ('00000000-0000-0000-0000-000000000001', 'ORD-9003', '2025-11-21',
   'Sana Malik', 'sana.malik@example.com', 'Islamabad',
   'Ergonomic Chair, Filing Cabinet', 'Furniture', 42500.00, 1);

-- A walk-in customer with a single order. The delete-anomaly demo uses it.
INSERT INTO staging.flat_sales (
  org_id, order_id, order_date,
  customer_name, customer_email, customer_city,
  product_name, category, unit_price, quantity
) VALUES
  ('00000000-0000-0000-0000-000000000001', 'ORD-9004', '2025-12-05',
   'Tariq Hussain', 'tariq.hussain@example.com', 'Hyderabad',
   'Monitor Stand', 'Office', 9800.00, 1);
