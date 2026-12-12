import type { Client } from "pg";

/**
 * The business schema, shaped for a model to explain: each table's columns,
 * types, nullability and its constraints (primary key, foreign keys, unique,
 * checks), with no sample rows and no Postgres internals.
 *
 * Auth tables live in D1 and are deliberately not described here.
 */

const BUSINESS_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
];

type ColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  not_null: boolean;
};

type ConstraintRow = {
  table_name: string;
  name: string;
  definition: string;
};

export type SchemaDescription = {
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string; notNull: boolean }>;
    constraints: Array<{ name: string; definition: string }>;
  }>;
};

export async function describeSchema(
  client: Client,
): Promise<SchemaDescription> {
  const columns = await client.query<ColumnRow>(
    `SELECT c.relname AS table_name,
            a.attname AS column_name,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            a.attnotnull AS not_null
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a
         ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      ORDER BY c.relname, a.attnum`,
    [BUSINESS_TABLES],
  );

  const constraints = await client.query<ConstraintRow>(
    `SELECT c.relname AS table_name,
            con.conname AS name,
            pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])
      ORDER BY c.relname, con.conname`,
    [BUSINESS_TABLES],
  );

  const byTable = new Map(
    BUSINESS_TABLES.map((name) => [
      name,
      {
        name,
        columns: [] as SchemaDescription["tables"][number]["columns"],
        constraints: [] as SchemaDescription["tables"][number]["constraints"],
      },
    ]),
  );

  for (const row of columns.rows) {
    byTable.get(row.table_name)?.columns.push({
      name: row.column_name,
      type: row.data_type,
      notNull: row.not_null,
    });
  }

  for (const row of constraints.rows) {
    byTable.get(row.table_name)?.constraints.push({
      name: row.name,
      definition: row.definition,
    });
  }

  return { tables: [...byTable.values()] };
}
