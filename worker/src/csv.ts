/**
 * Minimal RFC-4180-ish CSV interchange.
 *
 * The frontend is a separate package and cannot import this file, so it keeps a
 * mirror of the parser and of the header aliases (frontend/src/lib/csvPreview.ts)
 * for its import preview. A change to either must be made in both.
 */

interface CsvRow {
  [key: string]: string;
}

/** Cap on imported rows — a runaway paste must not hammer D1 for minutes. */
export const MAX_CSV_ROWS = 5000;

export function parseCsv(text: unknown): CsvRow[] {
  const s = String(text ?? '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const pushRow = () => {
    // a line with nothing but spaces between its commas is as blank as an empty one
    if (!row.some((f) => f.trim() !== '')) return;
    rows.push(row);
    if (rows.length > MAX_CSV_ROWS) throw new Error(`CSV import is capped at ${MAX_CSV_ROWS} rows`);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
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
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      pushRow();
      row = [];
    } else field += c;
  }
  row.push(field);
  pushRow();

  if (rows.length < 2) return [];
  // trim() also takes off the UTF-8 byte-order mark Excel puts before the
  // first header — without that, "CSV UTF-8" files would lose their first column
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((r) => {
    const obj: CsvRow = {};
    header.forEach((h, i) => (obj[h] = (r[i] ?? '').trim()));
    return obj;
  });
}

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

/** Map tolerant CSV headers onto the common product shape. */
export function rowsFromCsv(text: unknown): Record<string, unknown>[] {
  return parseCsv(text).map((r: Record<string, string>) => ({
    sku: r.sku || r.SKU || r.item_code || '',
    barcode: r.barcode || r.upc || r.ean || '',
    name: r.name || r.product_name || r.title || '',
    brand: r.brand || r.manufacturer || '',
    // a value that is not a number arrives as NaN: upsertProduct leaves it out,
    // and the import reports the row (csvRowProblem)
    price: r.price != null && r.price !== '' ? Number(r.price) : r.rrp ? Number(r.rrp) : null,
    // Stock is quantity's other name, and an empty cell means "no count" under
    // either. (It used to become 0 — a re-import zeroed every count the file
    // left blank.)
    quantity: r.quantity != null && r.quantity !== '' ? Number(r.quantity) : r.stock ? Number(r.stock) : undefined,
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
 */
export function csvRowProblem(row: Record<string, unknown>, written: boolean): string {
  const has = (v: unknown) => String(v ?? '') !== '';
  if (!written) {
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
  return problems.join(' ');
}
