import type { Client } from "pg";

/**
 * One company's sales settings.
 *
 * These are business values, so they live in Neon beside the company's rows,
 * under the same row-level security. The values are small and change rarely,
 * which is why the server also caches them in Workers KV (see the tools in
 * src/server.ts). A company with no row yet gets the defaults below; the first
 * update inserts the row.
 */

export type CompanySettings = {
	/** ISO 4217 code, three capitals, e.g. "USD" or "PKR". */
	currency: string;
	/** 1 = January, 12 = December. */
	fiscalYearStartMonth: number;
	/** Low-sales alert threshold, in the company's currency. 0 = off. */
	salesThreshold: number;
};

/** What a company sees before it has changed anything. */
export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
	currency: "USD",
	fiscalYearStartMonth: 1,
	salesThreshold: 10_000,
};

/** Only the fields the caller asked to change. */
export type CompanySettingsChange = {
	currency?: string;
	fiscalYearStartMonth?: number;
	salesThreshold?: number;
};

type SettingsRow = {
	currency: string;
	fiscalYearStartMonth: number;
	salesThreshold: number;
};

// The casts matter: numeric arrives as a string from Postgres, and shipping a
// string would break the tool's declared output type. The column is bounded
// well inside float8's exact range by its numeric(12, 2) type.
const SELECT_SETTINGS = `
  SELECT currency,
         fiscal_year_start_month AS "fiscalYearStartMonth",
         sales_threshold::float8 AS "salesThreshold"
    FROM company_settings
   WHERE org_id = $1`;

/**
 * Read one company's settings inside a tenant transaction.
 *
 * No row is not an error: a company that has never changed a setting sees the
 * defaults, so the tools never have to create a row just to answer a read.
 */
export async function readCompanySettings(
	client: Client,
	orgId: string,
): Promise<CompanySettings> {
	const { rows } = await client.query<SettingsRow>(SELECT_SETTINGS, [orgId]);

	return rows[0] ?? { ...DEFAULT_COMPANY_SETTINGS };
}

/**
 * Insert or update one company's settings inside a tenant transaction.
 *
 * COALESCE keeps every field that the caller left out, both on the insert (a
 * new row gets the defaults) and on the update (the existing value stays).
 * The row-level security policy checks the same org_id on the way in, so a bug
 * that passed another company's id would be refused by Postgres as well.
 */
export async function writeCompanySettings(
	client: Client,
	orgId: string,
	change: CompanySettingsChange,
): Promise<CompanySettings> {
	const { rows } = await client.query<SettingsRow>(
		`INSERT INTO company_settings
		        (org_id, currency, fiscal_year_start_month, sales_threshold, updated_at)
		 VALUES ($1, COALESCE($2::text, 'USD'), COALESCE($3::smallint, 1),
		         COALESCE($4::numeric, 10000), now())
		 ON CONFLICT (org_id) DO UPDATE
		    SET currency = COALESCE($2::text, company_settings.currency),
		        fiscal_year_start_month =
		          COALESCE($3::smallint, company_settings.fiscal_year_start_month),
		        sales_threshold =
		          COALESCE($4::numeric, company_settings.sales_threshold),
		        updated_at = now()
		 RETURNING currency,
		           fiscal_year_start_month AS "fiscalYearStartMonth",
		           sales_threshold::float8 AS "salesThreshold"`,
		[
			orgId,
			change.currency ?? null,
			change.fiscalYearStartMonth ?? null,
			change.salesThreshold ?? null,
		],
	);

	return rows[0];
}
