/**
 * The CSV import's preview, and how a file too big for one request is carried —
 * pure functions over the text.
 *
 * The file is read by the parser the server imports it with (shared/csv.ts):
 * one parser for both, so the preview is honest and the row numbers in the
 * server's report line up with the rows the owner saw.
 */
import { CSV_FIELDS, csvHeader, csvRecords, type CsvField } from '../../../shared/csv';

/** The most lines one request may carry, the header among them (the server's cap). */
export { MAX_CSV_ROWS } from '../../../shared/csv';
export type { CsvField } from '../../../shared/csv';

/** Rows of data per request once a file needs more than one; the header rides on each. */
export const CHUNK_ROWS = 2000;

const ALIAS_TO_FIELD = new Map<string, { field: CsvField; rank: number }>();
for (const [field, aliases] of CSV_FIELDS) aliases.forEach((alias, rank) => ALIAS_TO_FIELD.set(alias, { field, rank }));

/**
 * The file as rows of cells — its header first. Cells are trimmed as the server
 * trims them, and a row with nothing but spaces in every cell is dropped as the
 * server drops it. A header with nothing under it is no file.
 */
export function parseCsv(text: string): string[][] {
  const records = csvRecords(text);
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
  const of = (h: string) => ALIAS_TO_FIELD.get(csvHeader(h));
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
