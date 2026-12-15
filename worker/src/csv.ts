/**
 * Minimal RFC-4180-ish CSV interchange. The parser is shared with the page's
 * import preview (shared/csv.ts), so the preview and the import read a file
 * the same way.
 */
import { parseCsv, valueFor } from '../../shared/csv';

export { parseCsv, MAX_CSV_ROWS } from '../../shared/csv';
export type { CsvRow } from '../../shared/csv';

/** One cell as CSV writes it. A leading =+-@ would execute as a formula in
 *  Excel/Sheets — a quote in front keeps it plain text. */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  const guarded = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

/** Serialise rows of objects to CSV using the union of keys (first row's order first). */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');
}

/** A cell as a number: `none` when the cell is blank. A value that is not a number arrives as NaN: upsertProduct leaves it out, and the import reports the row (csvRowProblem). */
const numberOr = (cell: string | undefined, none: number | null | undefined): number | null | undefined =>
  cell === undefined ? none : Number(cell);

/** Map tolerant CSV headers onto the common product shape: each field is read from the first of its headers (CSV_FIELDS, in shared/csv.ts) with something in its cell. */
export function rowsFromCsv(text: unknown): Record<string, unknown>[] {
  return parseCsv(text).map((r) => ({
    sku: valueFor(r, 'sku') ?? '',
    barcode: valueFor(r, 'barcode') ?? '',
    name: valueFor(r, 'name') ?? '',
    brand: valueFor(r, 'brand') ?? '',
    price: numberOr(valueFor(r, 'price'), null),
    // Stock is quantity's other name, and an empty cell means "no count" under
    // either. (It used to become 0 — a re-import zeroed every count the file
    // left blank.)
    quantity: numberOr(valueFor(r, 'quantity'), undefined),
    minimum: numberOr(valueFor(r, 'minimum'), undefined),
    supplier: valueFor(r, 'supplier') ?? '',
    cost: numberOr(valueFor(r, 'cost'), null),
  }));
}

/** The most rows an import's report lists; beyond that the route says how many more there are. */
export const MAX_CSV_ERRORS = 500;

const notANumber = (v: unknown) => typeof v === 'number' && !Number.isFinite(v);

/**
 * Why an imported row needs the owner — '' when it does not.
 *
 * `written` is whether the import saved the row. A row that was not saved gets
 * the reason (upsertProduct's own rule: a row with no name can only update a
 * product the store already has). A row that was saved can still be reported:
 * a price or a quantity that is not a number is dropped from the save, and the
 * owner is told. An empty cell is simply no price / no count — not reported, or
 * a catalogue with an empty price column would be all warnings.
 *
 * `refused` is the import's own reason for holding a row back — the free
 * plan's product limit — and is the reason given for a row that has something
 * to save and was not saved for it.
 */
export function csvRowProblem(row: Record<string, unknown>, written: boolean, refused?: string): string {
  const has = (v: unknown) => String(v ?? '') !== '';
  if (!written) {
    // the import's own reason for holding a row back (the free plan's limit)
    if (refused && (has(row.name) || has(row.sku) || has(row.barcode))) return refused;
    if (!has(row.sku) && !has(row.barcode) && !has(row.name)) {
      return 'No name, SKU or barcode — there is nothing to save this row against.';
    }
    if (has(row.name)) return 'The row was not imported.';
    return has(row.sku)
      ? 'No product has this SKU yet and the row has no name — a new product needs a name.'
      : 'No product has this barcode yet and the row has no name — a new product needs a name.';
  }
  const problems: string[] = [];
  if (notANumber(row.price)) {
    problems.push('Price is not a number — the product was saved with no price. Fix it and import the row again.');
  }
  if (notANumber(row.quantity)) {
    problems.push('Quantity is not a number — the product was saved, but its stock count was not set. Fix it and import the row again.');
  }
  if (notANumber(row.minimum)) {
    problems.push('Minimum is not a number — the product was saved, but its low-stock line was not set. Fix it and import the row again.');
  }
  return problems.join(' ');
}
