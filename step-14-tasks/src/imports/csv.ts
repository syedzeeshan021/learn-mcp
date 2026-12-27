/**
 * The CSV contract for bulk_import_orders.
 *
 * One data row is one order line: customer_email, order_date, product_name and
 * quantity. The tool checks the header and the size limits here, before it
 * writes anything to Neon or puts anything on the queue. Row values themselves
 * are validated by the queue consumer, which records bad rows with a reason
 * instead of failing the whole import.
 */

export const IMPORT_CSV_HEADER = [
  "customer_email",
  "order_date",
  "product_name",
  "quantity",
] as const;

/** The CSV travels as text inside a tool call, so it passes through the model. */
export const MAX_IMPORT_CSV_BYTES = 64 * 1024;
export const MAX_IMPORT_ROWS = 1000;
export const IMPORT_BATCH_SIZE = 50;

export class CsvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvValidationError";
  }
}

export type ImportCsvRow = {
  /** 1-based data row number after the header; the idempotency key with importId. */
  rowNumber: number;
  customerEmail: string;
  orderDate: string;
  productName: string;
  quantity: string;
  /**
   * How many columns the CSV record actually had. A row with the wrong count
   * is still queued so the consumer can record it as a failed row with a
   * clear reason, rather than failing the whole file.
   */
  fieldCount: number;
};

/**
 * Parse CSV text into rows after checking its size, header and row count.
 *
 * Handles quoted fields, escaped quotes, CRLF and a UTF-8 BOM. Quoted fields
 * are split with a small state machine so a product name with a comma still
 * works; a product with a newline inside quotes is also kept in one row.
 */
export function parseImportCsv(text: string): ImportCsvRow[] {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_IMPORT_CSV_BYTES) {
    throw new CsvValidationError(
      `The CSV is ${bytes} bytes; the limit is ${MAX_IMPORT_CSV_BYTES} bytes. Split the file into smaller imports.`,
    );
  }

  const normalized = text.replace(/^\uFEFF/, "");
  if (normalized.trim().length === 0) {
    throw new CsvValidationError("The CSV is empty.");
  }

  const records = parseRecords(normalized);
  if (records.length === 0) {
    throw new CsvValidationError("The CSV is empty.");
  }

  const header = records[0].map((column) => column.trim());
  const expected = IMPORT_CSV_HEADER.join(",");
  if (
    header.length !== IMPORT_CSV_HEADER.length ||
    header.some((column, index) => column !== IMPORT_CSV_HEADER[index])
  ) {
    const found = header.join(",").slice(0, 160);
    throw new CsvValidationError(
      `The CSV header must be exactly: ${expected}. Found: ${found || "(empty)"}.`,
    );
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) {
    throw new CsvValidationError(
      `The CSV has a header but no data rows. Add at least one row after ${expected}.`,
    );
  }
  if (dataRecords.length > MAX_IMPORT_ROWS) {
    throw new CsvValidationError(
      `The CSV has ${dataRecords.length} data rows; the limit is ${MAX_IMPORT_ROWS} rows. Split the file into smaller imports.`,
    );
  }

  return dataRecords.map((values, index) => {
    const [customerEmail = "", orderDate = "", productName = "", quantity = ""] =
      values;
    return {
      rowNumber: index + 1,
      customerEmail: customerEmail.trim(),
      orderDate: orderDate.trim(),
      productName: productName.trim(),
      quantity: quantity.trim(),
      fieldCount: values.length,
    };
  });
}

function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
      continue;
    }

    if (ch === '"' && field.length === 0 && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      record.push(field);
      field = "";
      fieldStarted = false;
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      fieldStarted = false;
      if (ch === "\r" && text[i + 1] === "\n") i += 2;
      else i += 1;
      continue;
    }

    field += ch;
    fieldStarted = true;
    i += 1;
  }

  if (inQuotes) {
    throw new CsvValidationError(
      "The CSV is not valid CSV: a quoted field is not closed.",
    );
  }

  if (field.length > 0 || record.length > 0 || fieldStarted) {
    record.push(field);
    records.push(record);
  }

  return records;
}
