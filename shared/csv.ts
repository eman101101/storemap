/**
 * CSV as the product import reads it — RFC 4180, give or take.
 *
 * One parser for both packages: the Worker imports a file with it
 * (worker/src/csv.ts), and the page reads the file the same way before it is
 * sent, to preview it (frontend/src/lib/csvPreview.ts). The preview is only as
 * honest as that: both must drop the same blank rows for the row numbers in
 * the server's report to line up with the rows the owner saw. It used to be a
 * hand-kept mirror. Nothing in this file may need the page or the Worker.
 */

/** A row of an imported file, by its header as the parser reads it. */
export interface CsvRow {
  [key: string]: string;
}

/** Cap on imported rows — a runaway paste must not hammer D1 for minutes. */
export const MAX_CSV_ROWS = 5000;

/** How the parser reads a header: trimmed, lowercase, its spaces folded to underscores. (The trim also takes off a UTF-8 byte-order mark.) */
export const csvHeader = (cell: string): string => cell.trim().toLowerCase().replace(/\s+/g, '_');

/**
 * The file as rows of cells, its header first. Cells are trimmed, and a row
 * with nothing but spaces in every cell is dropped as a blank one is. More
 * than `maxRows` rows (the header among them) is an error, thrown as soon as
 * there are.
 */
export function csvRecords(text: string, maxRows: number = Number.POSITIVE_INFINITY): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const pushRow = () => {
    // a line with nothing but spaces between its commas is as blank as an empty one
    if (!row.some((f) => f.trim() !== '')) return;
    rows.push(row.map((f) => f.trim()));
    if (rows.length > maxRows) throw new Error(`CSV import is capped at ${maxRows} rows`);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      pushRow();
      row = [];
    } else field += c;
  }
  row.push(field);
  pushRow();
  return rows;
}

/**
 * The file as rows of objects. Fewer than two rows is no file: a header with
 * nothing under it reads as none. The trim in csvHeaders takes off the UTF-8
 * byte-order mark Excel puts before the first header — without that, "CSV
 * UTF-8" files would lose their first column.
 */
export function parseCsv(text: unknown): CsvRow[] {
  const rows = csvRecords(String(text ?? ''), MAX_CSV_ROWS);
  if (rows.length < 2) return [];
  const header = rows[0].map(csvHeader);
  return rows.slice(1).map((r) => {
    const obj: CsvRow = {};
    header.forEach((h, i) => (obj[h] = r[i] ?? ''));
    return obj;
  });
}

/** What a column can feed. */
export type CsvField = 'name' | 'sku' | 'barcode' | 'brand' | 'price' | 'quantity' | 'minimum' | 'supplier' | 'cost';

/** Each field and the headers that feed it, in the order the import tries them. */
export const CSV_FIELDS: readonly (readonly [field: CsvField, aliases: readonly string[]])[] = [
  ['sku', ['sku', 'item_code']],
  ['barcode', ['barcode', 'upc', 'ean']],
  ['name', ['name', 'product_name', 'title']],
  ['brand', ['brand', 'manufacturer']],
  ['price', ['price', 'rrp']],
  ['quantity', ['quantity', 'stock', 'qty']],
  // the low-stock line: how few may be on hand before the owner wants to know
  ['minimum', ['minimum', 'min_stock', 'reorder_point', 'reorder']],
  // stock control: who the item is bought from (by name) and what the shop pays for one
  ['supplier', ['supplier', 'vendor', 'distributor']],
  ['cost', ['cost', 'cost_price', 'wholesale', 'unit_cost']],
];

const ALIASES = new Map<string, readonly string[]>(CSV_FIELDS.map(([field, aliases]) => [field, aliases]));

/** The first header that feeds `field` whose cell is not blank — undefined when none is. */
export function valueFor(row: CsvRow, field: CsvField): string | undefined {
  for (const alias of ALIASES.get(field) ?? []) if (row[alias]) return row[alias];
  return undefined;
}
