/**
 * The CSV import's preview, and how a file too big for one request is carried —
 * pure functions over the text.
 *
 * The parser and the header aliases MIRROR the server's (worker/src/csv.ts).
 * The two are separate packages and cannot share code, so a change to one has
 * to be made in the other. The preview is only as honest as that mirror, and the
 * row numbers in the server's report only line up with these rows because both
 * drop the same blank rows.
 */

/** The most lines one request may carry, the header among them (the server's cap). */
export const MAX_CSV_ROWS = 5000;

/** Rows of data per request once a file needs more than one; the header rides on each. */
export const CHUNK_ROWS = 2000;

/** What a column can feed. */
export type CsvField = 'name' | 'sku' | 'barcode' | 'brand' | 'price' | 'quantity';

/** Each field and the headers that feed it, in the order the server tries them (rowsFromCsv). */
const FIELDS: [CsvField, string[]][] = [
  ['sku', ['sku', 'item_code']],
  ['barcode', ['barcode', 'upc', 'ean']],
  ['name', ['name', 'product_name', 'title']],
  ['brand', ['brand', 'manufacturer']],
  ['price', ['price', 'rrp']],
  ['quantity', ['quantity', 'stock']],
];

const ALIAS_TO_FIELD = new Map<string, { field: CsvField; rank: number }>();
for (const [field, aliases] of FIELDS) aliases.forEach((alias, rank) => ALIAS_TO_FIELD.set(alias, { field, rank }));

/** A header as the server reads it: lowercase, its spaces folded to underscores. (trim() also takes off a UTF-8 byte-order mark.) */
const normalize = (header: string) => header.trim().toLowerCase().replace(/\s+/g, '_');

/**
 * The file as rows of cells — its header first. Cells are trimmed as the server
 * trims them, and a row with nothing but spaces in every cell is dropped as the
 * server drops it. A header with nothing under it is no file.
 */
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const push = () => {
    if (row.some((f) => f.trim() !== '')) records.push(row.map((f) => f.trim()));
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
      push();
      row = [];
    } else field += c;
  }
  row.push(field);
  push();
  if (records.length < 2) return [];
  // a short row's missing cells are blank, as the server reads them
  const width = records[0].length;
  return records.map((r, i) => (i === 0 || r.length >= width ? r : [...r, ...Array.from({ length: width - r.length }, () => '')]));
}

/** One cell as CSV writes it. */
const csvCell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** Rows of cells as the text a request carries (RFC 4180: CRLF between rows, none at the end). */
export const toCsvText = (records: string[][]) => records.map((r) => r.map(csvCell).join(',')).join('\r\n');

export interface ColumnMap {
  /** The header as the owner wrote it. */
  header: string;
  /** The field it feeds — null for one the server ignores. */
  field: CsvField | null;
  /** True of a second header for the same field: the server reads it only where the one it tries first is blank. */
  backup: boolean;
}

/** Every header of a file, and what the server does with it. */
export function mapColumns(header: string[]): ColumnMap[] {
  const of = (h: string) => ALIAS_TO_FIELD.get(normalize(h));
  // for each field, the rank of the header the server tries first
  const first = new Map<CsvField, number>();
  for (const h of header) {
    const hit = of(h);
    if (hit) first.set(hit.field, Math.min(first.get(hit.field) ?? Infinity, hit.rank));
  }
  return header.map((h) => {
    const hit = of(h);
    return { header: h, field: hit?.field ?? null, backup: hit ? hit.rank > first.get(hit.field)! : false };
  });
}

export interface CsvPreview {
  /** Every header, and what it feeds. */
  columns: ColumnMap[];
  /** The headers that feed nothing. */
  ignored: string[];
  /** Neither a name nor a sku column: nothing new can be saved from this file. */
  missingKey: boolean;
  /** Rows of data. */
  rows: number;
  /** The first five rows of data. */
  sample: string[][];
  /** The requests it will take. */
  batches: number;
  /** A header with nothing under it — or nothing at all. */
  empty: boolean;
}

/** What an owner needs to know about a file before it is imported — `records` as parseCsv reads it. */
export function previewCsv(records: string[][]): CsvPreview {
  const [header = [], ...data] = records;
  if (!data.length) return { columns: [], ignored: [], missingKey: false, rows: 0, sample: [], batches: 0, empty: true };
  const columns = mapColumns(header);
  return {
    columns,
    ignored: columns.filter((c) => !c.field).map((c) => c.header.trim() || '(unnamed column)'),
    missingKey: !columns.some((c) => c.field === 'name' || c.field === 'sku'),
    rows: data.length,
    sample: data.slice(0, 5),
    batches: Math.ceil(data.length / CHUNK_ROWS),
    empty: false,
  };
}

/**
 * A file too big for one request, as the requests that carry it: `size` rows of
 * data each (the last may be short), the header on every one. A file with no
 * rows of data is no request at all.
 */
export function chunkCsv(records: string[][], size: number = CHUNK_ROWS): string[][][] {
  const [header, ...data] = records;
  if (!header || !data.length) return [];
  const chunks: string[][][] = [];
  for (let at = 0; at < data.length; at += size) chunks.push([header, ...data.slice(at, at + size)]);
  return chunks;
}
