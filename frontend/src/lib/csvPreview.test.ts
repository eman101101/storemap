/** The import preview's logic (lib/csvPreview.ts): the parser and header
 *  aliases mirror the server's, the preview tells the owner what will happen to
 *  each column and row, and a file too big for one request is cut into chunks. */
import { describe, it, expect } from 'vitest';
import {
  parseCsv, toCsvText, mapColumns, previewCsv, chunkCsv, MAX_CSV_ROWS, CHUNK_ROWS,
} from './csvPreview';

/** The preview of a file's text. */
const previewOf = (text: string) => previewCsv(parseCsv(text));

/** `n` data rows under a header: "sku,name,quantity". */
const file = (n: number) => ['sku,name,quantity', ...Array.from({ length: n }, (_, i) => `S-${i},Item ${i},${i}`)].join('\n');

describe('parseCsv — the server’s parser, mirrored', () => {
  it('reads quoted fields, doubled quotes and either line ending, trimming cells as the server does', () => {
    expect(parseCsv('sku,name\r\n"A,1","Milk ""oat"" 1L"\n B-2 ,  Beans  \n')).toEqual([
      ['sku', 'name'],
      ['A,1', 'Milk "oat" 1L'],
      ['B-2', 'Beans'],
    ]);
  });

  it('drops blank rows — empty, or nothing but spaces — and a trailing newline', () => {
    expect(parseCsv('sku,name\n\nA-1,Apples\n ,  \n\nB-2,Beans\n')).toEqual([
      ['sku', 'name'],
      ['A-1', 'Apples'],
      ['B-2', 'Beans'],
    ]);
  });

  it('drops a UTF-8 byte-order mark before the first header (Excel’s "CSV UTF-8")', () => {
    expect(parseCsv('\uFEFFsku,name\nA-1,Apples')).toEqual([['sku', 'name'], ['A-1', 'Apples']]);
  });

  it('a header with nothing under it is no file', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('sku,name\n')).toEqual([]);
    expect(parseCsv('sku,name\n,\n')).toEqual([]);
  });

  it('a row may be short: its missing cells are blank', () => {
    expect(parseCsv('sku,name,price\nA-1\nB-2,Beans,')).toEqual([['sku', 'name', 'price'], ['A-1', '', ''], ['B-2', 'Beans', '']]);
  });
});

describe('mapColumns — the server’s header aliases, mirrored', () => {
  it('says which field each header feeds, as the owner wrote it', () => {
    expect(mapColumns(['Item Code', 'Product Name', 'Stock', 'RRP'])).toEqual([
      { header: 'Item Code', field: 'sku', backup: false },
      { header: 'Product Name', field: 'name', backup: false },
      { header: 'Stock', field: 'quantity', backup: false },
      { header: 'RRP', field: 'price', backup: false },
    ]);
    expect(mapColumns(['SKU', 'UPC', 'EAN', 'Title', 'Manufacturer', 'Brand', 'quantity', 'price'])).toEqual([
      { header: 'SKU', field: 'sku', backup: false },
      { header: 'UPC', field: 'barcode', backup: false },
      { header: 'EAN', field: 'barcode', backup: true },
      { header: 'Title', field: 'name', backup: false },
      { header: 'Manufacturer', field: 'brand', backup: true },
      { header: 'Brand', field: 'brand', backup: false },
      { header: 'quantity', field: 'quantity', backup: false },
      { header: 'price', field: 'price', backup: false },
    ]);
  });

  it('does not care about case, spaces around a header, or spaces inside it', () => {
    expect(mapColumns(['  sku ', 'Product   Name', 'ITEM CODE'])).toEqual([
      { header: '  sku ', field: 'sku', backup: false },
      { header: 'Product   Name', field: 'name', backup: false },
      { header: 'ITEM CODE', field: 'sku', backup: true },
    ]);
  });

  it('names every header it does not know as ignored', () => {
    // "Qty" is one of the server's own names for the count, as "Stock" is
    expect(mapColumns(['name', 'Qty', 'Description', 'Department'])).toEqual([
      { header: 'name', field: 'name', backup: false },
      { header: 'Qty', field: 'quantity', backup: false },
      { header: 'Description', field: null, backup: false },
      { header: 'Department', field: null, backup: false },
    ]);
  });
});

describe('previewCsv', () => {
  it('shows the columns, the first five rows, and how many rows there are', () => {
    const p = previewOf('Product Name,Item Code,Stock,Qty\n' + Array.from({ length: 9 }, (_, i) => `Item ${i},S-${i},${i},x`).join('\n'));
    // two names for the count: the first with something in its cells is read, the second stands behind it
    expect(p.columns.map((c) => `${c.header} → ${c.field}`)).toEqual(['Product Name → name', 'Item Code → sku', 'Stock → quantity', 'Qty → quantity']);
    expect(p.ignored).toEqual([]);
    expect(p.rows).toBe(9);
    expect(p.sample).toHaveLength(5);
    expect(p.sample[4]).toEqual(['Item 4', 'S-4', '4', 'x']);
    expect(p.missingKey).toBe(false);
    expect(p.batches).toBe(1);
    expect(p.empty).toBe(false);
  });

  it('warns when there is neither a name nor a sku column', () => {
    expect(previewOf('barcode,price\n4001,2').missingKey).toBe(true);
    expect(previewOf('name,price\nBeans,2').missingKey).toBe(false);
    expect(previewOf('sku,price\nA-1,2').missingKey).toBe(false);
  });

  it('counts the rows against what one request may carry', () => {
    expect(previewOf(file(MAX_CSV_ROWS - 1)).batches).toBe(3); // 4,999 rows: the most one request may carry
    expect(previewOf(file(CHUNK_ROWS)).batches).toBe(1);
    expect(previewOf(file(CHUNK_ROWS + 1)).batches).toBe(2);
    expect(previewOf(file(120_000)).rows).toBe(120_000);
    expect(previewOf(file(120_000)).batches).toBe(60);
  });

  it('is empty for no file at all', () => {
    expect(previewOf('')).toEqual(expect.objectContaining({ empty: true, rows: 0, columns: [], ignored: [], sample: [], batches: 0, missingKey: false }));
    expect(previewOf('sku,name\n').empty).toBe(true);
  });
});

describe('chunkCsv — a file too big for one request', () => {
  const records = parseCsv(file(4501));
  it('exact row counts, the header on every chunk, a trailing partial chunk', () => {
    expect(records).toHaveLength(4502); // the header, then the rows
    const chunks = chunkCsv(records, 2000);
    expect(chunks).toHaveLength(3);
    expect(chunks.map((c) => c.length - 1)).toEqual([2000, 2000, 501]);
    for (const chunk of chunks) expect(chunk[0]).toEqual(['sku', 'name', 'quantity']);
    // nothing lost, nothing twice
    expect(chunks.flatMap((c) => c.slice(1))).toEqual(records.slice(1));
  });

  it('a file that fits is one chunk; a file with no rows is none', () => {
    expect(chunkCsv(parseCsv(file(2000)), 2000)).toHaveLength(1);
    expect(chunkCsv(parseCsv(file(7)), 2000)).toEqual([parseCsv(file(7))]);
    expect(chunkCsv([], 2000)).toEqual([]);
  });

  it('writes each chunk as CSV the server reads back as the same rows', () => {
    const tricky = parseCsv('sku,name,note\r\n"A,1","Say ""hi""","two\nlines"\nB-2,Beans,plain');
    const text = toCsvText(tricky);
    expect(text.split('\n')).toHaveLength(4); // the header, two rows, and the line break inside a cell
    expect(text).toContain('"A,1","Say ""hi""","two\nlines"');
    expect(text).toContain('\nB-2,Beans,plain');
    expect(text.endsWith('\n')).toBe(false);
    expect(parseCsv(text)).toEqual(tricky);
    // a header on its own is a line of its own
    expect(toCsvText([['sku', 'name']])).toBe('sku,name');
  });
});
