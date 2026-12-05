/**
 * The CSV interchange helpers (src/csv.ts): what the parser accepts, how the
 * tolerant headers map, and what an import tells the owner about a row it
 * could not use as sent. The frontend keeps a mirror of the parser and the
 * aliases (frontend/src/lib/csvPreview.ts) — a change here needs one there.
 */
import { describe, it, expect } from 'vitest';
import { parseCsv, rowsFromCsv, toCsv, csvCell, csvRowProblem, MAX_CSV_ERRORS } from '../src/csv';

describe('parseCsv', () => {
  it('reads quoted fields, doubled quotes and either line ending', () => {
    expect(parseCsv('name,sku\r\n"Milk, 1L",MILK-1\r\n"Say ""hi""",HI\n')).toEqual([
      { name: 'Milk, 1L', sku: 'MILK-1' },
      { name: 'Say "hi"', sku: 'HI' },
    ]);
    // a row whose every cell is empty is no row at all
    expect(parseCsv('name,sku\n\n, \nBeans,\n')).toEqual([{ name: 'Beans', sku: '' }]);
  });

  it('drops a UTF-8 byte-order mark: Excel’s "CSV UTF-8" puts one before the first header', () => {
    // left in place, the first header would read as BOM+sku and the SKU column would be ignored
    expect(parseCsv('\uFEFFsku,name\nMILK-1,Milk 1L')).toEqual([{ sku: 'MILK-1', name: 'Milk 1L' }]);
    // only a leading one: the mark is a character anywhere else
    expect(parseCsv('name,note\na\uFEFFb,x')).toEqual([{ name: 'a\uFEFFb', note: 'x' }]);
  });
});

describe('rowsFromCsv — the tolerant headers', () => {
  it('maps each alias, and an empty cell falls through to the next name or to nothing', () => {
    expect(rowsFromCsv('Item Code,Product Name,Stock\nABC,Beans,10')[0]).toMatchObject({ sku: 'ABC', name: 'Beans', quantity: 10 });
    expect(rowsFromCsv('SKU,UPC\n,4001234')[0]).toMatchObject({ sku: '', barcode: '4001234' });
    expect(rowsFromCsv('barcode,EAN\n,5012345')[0]).toMatchObject({ barcode: '5012345' });
    expect(rowsFromCsv('Product Name,Title\n,Oat Milk')[0]).toMatchObject({ name: 'Oat Milk' });
    expect(rowsFromCsv('Brand,Manufacturer\n,Acme')[0]).toMatchObject({ brand: 'Acme' });
    expect(rowsFromCsv('Price,RRP\n,3.50')[0]).toMatchObject({ price: 3.5 });
    expect(rowsFromCsv('Price,RRP\n2.50,9.99')[0]).toMatchObject({ price: 2.5 });
    expect(rowsFromCsv('sku,Price,RRP\nA-1,')[0]).toMatchObject({ price: null }); // no price at all
  });

  it('an empty Stock cell means "no count", exactly like an empty quantity cell', () => {
    // it used to become 0 — a re-import zeroed every stock count the file left blank
    expect(rowsFromCsv('sku,Stock\nA-1,')[0]).toMatchObject({ quantity: undefined });
    expect(rowsFromCsv('sku,quantity\nA-1,')[0]).toMatchObject({ quantity: undefined });
    expect(rowsFromCsv('sku,quantity,Stock\nA-1,,')[0]).toMatchObject({ quantity: undefined });
    expect(rowsFromCsv('sku,Stock\nA-1,12')[0]).toMatchObject({ quantity: 12 });
    // quantity wins where both columns are filled
    expect(rowsFromCsv('sku,quantity,Stock\nA-1,3,9')[0]).toMatchObject({ quantity: 3 });
    // no stock column at all
    expect(rowsFromCsv('sku,name\nA-1,Apples')[0]).toHaveProperty('quantity', undefined);
  });

  it('hands a value that is not a number on as NaN, for the route to report', () => {
    expect(rowsFromCsv('sku,price,quantity\nA-1,"3,50",twelve')[0]).toMatchObject({ price: NaN, quantity: NaN });
  });
});

describe('csvCell — one cell, as toCsv writes it', () => {
  it('quotes what CSV needs quoted, and nothing else', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('x,y')).toBe('"x,y"');
    expect(csvCell('Say "hi"')).toBe('"Say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(2.5)).toBe('2.5');
  });

  it('keeps the formula guard: a cell that starts like a formula stays text', () => {
    for (const cell of ['=SUM(A1:A2)', '+1', '-2', '@cmd']) expect(csvCell(cell)).toBe(`'${cell}`);
    // a minus that is not first is just a character
    expect(csvCell('401-2')).toBe('401-2');
  });

  it('is what toCsv writes for every cell', () => {
    const rows: Record<string, unknown>[] = [{ a: 'x,y', b: null, c: 3, d: '=1+1' }, { a: 'Say "hi"', b: 'two\nlines', c: -0.5, d: '+x' }];
    const cells = ['a', 'b', 'c', 'd'];
    expect(toCsv(rows)).toBe([cells, ...rows.map((r) => cells.map((c) => r[c]))].map((r) => r.map(csvCell).join(',')).join('\r\n'));
  });
});

describe('csvRowProblem — why a row needs the owner', () => {
  const row = (csv: string) => rowsFromCsv(`sku,name,barcode,price,quantity\n${csv}`)[0]; // cells in that column order
  const SKU = 'No product has this SKU yet and the row has no name — a new product needs a name.';
  const BARCODE = 'No product has this barcode yet and the row has no name — a new product needs a name.';
  const PRICE = 'Price is not a number — the product was saved with no price. Fix it and import the row again.';
  const QUANTITY = 'Quantity is not a number — the product was saved, but its stock count was not set. Fix it and import the row again.';

  it('is silent for a row that saved as sent — blank price and quantity cells included', () => {
    expect(csvRowProblem(row('A-1,Apples,,1.2,10'), true)).toBe('');
    expect(csvRowProblem(row('A-1,Apples,,'), true)).toBe('');
    expect(csvRowProblem(row('A-1,,,'), true)).toBe(''); // a SKU the store already has: brand, price and count still update
  });

  it('a row with no name, SKU or barcode cannot be saved at all', () => {
    // (a row whose every cell is empty never gets this far: the parser drops it)
    const blank = rowsFromCsv('sku,name,price,notes\n,,2.5,only a note')[0];
    expect(csvRowProblem(blank, false)).toBe('No name, SKU or barcode — there is nothing to save this row against.');
  });

  it('a SKU or a barcode with no name is saved only if the store already has it', () => {
    expect(csvRowProblem(row('C-3,,,1,'), false)).toBe(SKU);
    expect(csvRowProblem(row(',,99001,,'), false)).toBe(BARCODE);
    expect(csvRowProblem(row('C-3,,,1,'), true)).toBe('');
    expect(csvRowProblem(row(',,99001,,'), true)).toBe('');
  });

  it('a price or a quantity that is not a number was dropped from a row that did save', () => {
    expect(csvRowProblem(row('D-4,Dates,,abc,'), true)).toBe(PRICE);
    expect(csvRowProblem(row('E-5,Edam,,2,five'), true)).toBe(QUANTITY);
    expect(csvRowProblem(row('F-6,Figs,,one,two'), true)).toBe(`${PRICE} ${QUANTITY}`);
    // a row that did not save says why it did not, and nothing about its other cells
    expect(csvRowProblem(row('G-7,,,abc,'), false)).toBe(SKU);
    // …and a named row that was not written is not a case the import knows: said plainly
    expect(csvRowProblem(row('H-8,Hazelnuts,,'), false)).toBe('The row was not imported.');
  });

  it('bounds the report: a list is cut at MAX_CSV_ERRORS rows', () => {
    expect(MAX_CSV_ERRORS).toBe(500);
  });
});
