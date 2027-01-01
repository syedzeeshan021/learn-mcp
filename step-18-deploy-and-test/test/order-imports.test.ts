import { describe, expect, it } from "vitest";
import {
  CsvValidationError,
  IMPORT_BATCH_SIZE,
  MAX_IMPORT_CSV_BYTES,
  MAX_IMPORT_ROWS,
  parseImportCsv,
} from "../src/imports/csv";
import {
  buildImportBatchMessages,
  importBatchMessageSchema,
} from "../src/imports/messages";
import { callMcp, callTool, createUser, mintToken } from "./helpers";

const HEADER = "customer_email,order_date,product_name,quantity";

describe("bulk import CSV parsing", () => {
  it("parses BOM, CRLF, quoted commas and escaped quotes", () => {
    const csv =
      `${HEADER}\r\n` +
      `"ayesha.khan@example.com",2025-01-04,"Desk Lamp, Large",2\r\n` +
      `bilal.ahmed@example.com,2025-02-05,"Notebook ""Set""",3\r\n`;

    expect(parseImportCsv(`\uFEFF${csv}`)).toEqual([
      {
        rowNumber: 1,
        customerEmail: "ayesha.khan@example.com",
        orderDate: "2025-01-04",
        productName: "Desk Lamp, Large",
        quantity: "2",
        fieldCount: 4,
      },
      {
        rowNumber: 2,
        customerEmail: "bilal.ahmed@example.com",
        orderDate: "2025-02-05",
        productName: 'Notebook "Set"',
        quantity: "3",
        fieldCount: 4,
      },
    ]);
  });

  it("keeps a short row as a numbered row so the consumer can report it", () => {
    const rows = parseImportCsv(
      `${HEADER}\nsana.malik@example.com,2025-03-01,Desk Lamp\n`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowNumber: 1,
      productName: "Desk Lamp",
      quantity: "",
      fieldCount: 3,
    });
  });

  it("rejects a wrong header before anything is written", () => {
    expect(() =>
      parseImportCsv("email,order_date,product_name,quantity\nx,2025-01-01,y,1"),
    ).toThrow(CsvValidationError);
    expect(() =>
      parseImportCsv("email,order_date,product_name,quantity\nx,2025-01-01,y,1"),
    ).toThrow(/header must be exactly/);
  });

  it("rejects empty files, missing data rows, and unclosed quotes", () => {
    expect(() => parseImportCsv("")).toThrow(/empty/);
    expect(() => parseImportCsv(`${HEADER}\n`)).toThrow(/no data rows/);
    expect(() => parseImportCsv(`${HEADER}\n"unclosed,2025-01-01,x,1`)).toThrow(
      /not valid CSV/,
    );
  });

  it("rejects files over the byte or row limit", () => {
    const big = `${HEADER}\n${"a".repeat(MAX_IMPORT_CSV_BYTES)}`;
    expect(() => parseImportCsv(big)).toThrow(/limit is/);

    const many = `${HEADER}\n${Array.from(
      { length: MAX_IMPORT_ROWS + 1 },
      (_, i) => `u${i}@example.com,2025-01-01,Desk Lamp,1`,
    ).join("\n")}`;
    expect(() => parseImportCsv(many)).toThrow(/data rows/);
  });
});

describe("bulk import queue messages", () => {
  it("splits rows into batches of 50 and wraps each in the tenant envelope", () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({
      rowNumber: i + 1,
      customerEmail: `user${i + 1}@example.com`,
      orderDate: "2025-01-04",
      productName: "Desk Lamp",
      quantity: "1",
      fieldCount: 4,
    }));
    const envelope = {
      orgId: "org-1",
      userId: "user-1",
      requestId: "request-1",
    };

    const messages = buildImportBatchMessages(
      envelope,
      "00000000-0000-4000-8000-000000000001",
      rows,
    );

    expect(messages).toHaveLength(3);
    expect(messages.map((message) => message.rows.length)).toEqual([50, 50, 20]);
    expect(messages.map((message) => message.batchNumber)).toEqual([1, 2, 3]);
    for (const message of messages) {
      expect(message.rows.length).toBeLessThanOrEqual(IMPORT_BATCH_SIZE);
      expect(message.envelope).toEqual(envelope);
      expect(importBatchMessageSchema.safeParse(message).success).toBe(true);
    }
    expect(messages[0].rows[0]?.rowNumber).toBe(1);
    expect(messages[2].rows.at(-1)?.rowNumber).toBe(120);
  });
});

describe("bulk_import_orders tool", () => {
  it("is listed with the right annotations and rejects undeclared arguments", async () => {
    const user = await createUser("Import Tool Lister");
    const token = await mintToken(user);
    const listed = await callMcp(token, "tools/list", {});
    const tool = (listed.body.result.tools ?? []).find(
      (entry) => entry.name === "bulk_import_orders",
    ) as
      | {
          name: string;
          annotations?: {
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
          };
        }
      | undefined;
    expect(tool).toBeDefined();
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });

    const extra = await callTool(token, "bulk_import_orders", {
      csv: `${HEADER}\nx@example.com,2025-01-01,Desk Lamp,1`,
      org_id: "another-company",
    });
    expect(extra.body.result.isError).toBe(true);
    expect(extra.body.result.content[0]?.text).toMatch(/Unrecognized key/);
  });

  it("rejects a bad header or oversized CSV without touching Neon", async () => {
    const user = await createUser("Import Tool Validator");
    const token = await mintToken(user);

    const badHeader = await callTool(token, "bulk_import_orders", {
      csv: "customer_email,product_name\nx@example.com,Desk Lamp",
    });
    expect(badHeader.body.result.isError).toBe(true);
    expect(badHeader.body.result.content[0]?.text).toMatch(
      /header must be exactly/,
    );

    const tooBig = await callTool(token, "bulk_import_orders", {
      csv: `${HEADER}\n${"a".repeat(MAX_IMPORT_CSV_BYTES)}`,
    });
    expect(tooBig.body.result.isError).toBe(true);
    expect(tooBig.body.result.content[0]?.text).toMatch(/limit is/);
  });
});
