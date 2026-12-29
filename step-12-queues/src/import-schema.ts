import { z } from "zod";

export const MAX_CSV_BYTES = 100_000;
export const MAX_CSV_ROWS = 1_000;
export const IMPORT_BATCH_SIZE = 50;
export const EXPECTED_CSV_HEADERS = [
  "customer_email",
  "product_name",
  "quantity",
  "order_date",
] as const;

export const orderImportRowSchema = z.object({
  rowNumber: z.number().int().min(1),
  customerEmail: z.string(),
  productName: z.string(),
  quantity: z.string(),
  orderDate: z.string(),
});

export type OrderImportRow = z.infer<typeof orderImportRowSchema>;

export const orderImportBatchMessageSchema = z.object({
  importId: z.string().min(1),
  tenant: z.object({
    orgId: z.string().min(1),
    userId: z.string().min(1),
    requestId: z.string().min(1),
  }),
  rows: z.array(orderImportRowSchema).min(1).max(IMPORT_BATCH_SIZE),
});

export type OrderImportBatchMessage = z.infer<
  typeof orderImportBatchMessageSchema
>;

/**
 * Parse a single RFC-4180 CSV line into trimmed fields.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }

  fields.push(current.trim());
  return fields;
}

export type ParsedCsvResult =
  | { ok: true; rows: OrderImportRow[] }
  | { ok: false; error: string };

/**
 * Validate CSV byte size, header columns, and row count, returning parsed
 * raw row values with 1-based data row numbers for reporting.
 */
export function parseOrdersCsv(csvText: string): ParsedCsvResult {
  const byteLength = new TextEncoder().encode(csvText).byteLength;
  if (byteLength > MAX_CSV_BYTES) {
    return {
      ok: false,
      error: `CSV exceeds the ${MAX_CSV_BYTES.toLocaleString("en-US")}-byte limit (${byteLength.toLocaleString("en-US")} bytes). Split the file into smaller imports.`,
    };
  }

  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .filter((line) => line.trim().length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      error:
        "CSV must include a header row (customer_email,product_name,quantity,order_date) and at least one data row.",
    };
  }

  const headerFields = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const expected = [...EXPECTED_CSV_HEADERS];
  if (
    headerFields.length !== expected.length ||
    expected.some((col, idx) => headerFields[idx] !== col)
  ) {
    return {
      ok: false,
      error: `Invalid CSV header. Expected exact columns: ${EXPECTED_CSV_HEADERS.join(",")}. Got: ${headerFields.join(",")}.`,
    };
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_CSV_ROWS) {
    return {
      ok: false,
      error: `CSV has ${dataLines.length} rows, exceeding the maximum of ${MAX_CSV_ROWS} rows per import.`,
    };
  }

  const rows: OrderImportRow[] = dataLines.map((line, index) => {
    const fields = parseCsvLine(line);
    return {
      rowNumber: index + 1,
      customerEmail: fields[0] ?? "",
      productName: fields[1] ?? "",
      quantity: fields[2] ?? "",
      orderDate: fields[3] ?? "",
    };
  });

  return { ok: true, rows };
}
