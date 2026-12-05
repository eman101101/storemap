/** The one import dialog: what it shows about a file before anything is sent,
 *  and what it reports afterwards. The server is stubbed at `api.importCsv`. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import CsvImportModal, { MAX_FILE_BYTES } from './CsvImportModal';
import { api, ApiError, type CsvImportResult } from '../api';

const HEADER = 'sku,name,quantity,notes';
const CSV = [HEADER, 'A-1,Apples,10,first', 'B-2,Beans,12,', 'C-3,Carrots,3,', 'D-4,Durians,five,', 'E-5,,2,'].join('\n');
const SKU_NEEDS_A_NAME = 'No product has this SKU yet and the row has no name — a new product needs a name.';
const PRICE_NOT_A_NUMBER = 'Price is not a number — the product was saved with no price. Fix it and import the row again.';

/** A file of `n` rows under `HEADER`: "S-0,Item 0,0,"… */
const file = (n: number) => [HEADER, ...Array.from({ length: n }, (_, i) => `S-${i},Item ${i},${i},`)].join('\n');

const paste = (text: string) => fireEvent.change(screen.getByLabelText(/Paste CSV/), { target: { value: text } });
const drop = (file: File) => fireEvent.drop(screen.getByRole('button', { name: /Drag a .*file/ }), { dataTransfer: { files: [file] } });

function clipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
});

describe('CsvImportModal — before anything is sent', () => {
  it('previews the columns as soon as there is text, and how many rows there are', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    expect(screen.queryByText(/→/)).toBeNull(); // nothing is mapped until there is text
    paste('Product Name,Item Code,Stock\nApples,A-1,10');
    expect(await screen.findByText('Product Name → name')).toBeInTheDocument();
    expect(screen.getByText('Item Code → sku')).toBeInTheDocument();
    expect(screen.getByText('Stock → quantity')).toBeInTheDocument();
    expect(screen.getByText('1 row')).toBeInTheDocument();
    expect(screen.queryByText(/— ignored/)).toBeNull();
  });

  it('names the columns the server will ignore', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(CSV);
    expect(await screen.findByText('notes — ignored')).toBeInTheDocument();
    expect(screen.getByText('sku → sku')).toBeInTheDocument();
    expect(screen.queryByText(/quantity — ignored/)).toBeNull();
  });

  it('says when a second header is read only where the first is blank', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste('name,Title,price,RRP\nBeans,Beans,2,3');
    expect(await screen.findByText('RRP → price')).toBeInTheDocument();
    expect(screen.getByText(/only where price is blank/)).toBeInTheDocument();
  });

  it('warns when there is neither a name nor a sku column — nothing new can come from such a file', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste('barcode,price\n4001,2');
    expect(await screen.findByText(/neither a name nor a sku column/i)).toBeInTheDocument();
    cleanup();
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(CSV);
    await screen.findByText('5 rows');
    expect(screen.queryByText(/neither a name nor a sku column/i)).toBeNull();
  });

  it('shows the first rows, as a spreadsheet would', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(9));
    expect(await screen.findAllByRole('row')).toHaveLength(6); // the header, then five rows
    expect(screen.getByText('Item 4')).toBeInTheDocument();
    expect(screen.queryByText('Item 5')).toBeNull();
    expect(screen.getByText('9 rows')).toBeInTheDocument();
  });

  it('plans the batches before a large file is sent', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(4_500));
    expect(await screen.findByText(/4,500 rows in 3 batches/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 3 batches' })).toBeInTheDocument();
  });

  it('a dropped file is read and previewed', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    drop(new File(['sku,name\nA-1,Apples\nB-2,Beans'], 'products.csv', { type: 'text/csv' }));
    expect(await screen.findByText('2 rows')).toBeInTheDocument();
    expect(screen.getByText('products.csv')).toBeInTheDocument();
    expect(screen.getByLabelText(/Paste CSV/)).toHaveValue('sku,name\nA-1,Apples\nB-2,Beans');
  });

  it('refuses a file over the size limit, and one that is not CSV at all', async () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    const big = new File(['sku,name'], 'huge.csv', { type: 'text/csv' });
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 });
    drop(big);
    expect(await screen.findByText(/"huge\.csv" is 32\.0 MB — the limit here is 32 MB/)).toBeInTheDocument();

    drop(new File(['x'], 'catalogue.xlsx', { type: 'text/csv' })); // whatever the browser calls it
    expect(await screen.findByText(/spreadsheet workbook/i)).toBeInTheDocument();

    // a spreadsheet saved as "Unicode text": UTF-16, which this does not read
    const utf16 = new File([new Uint8Array([0xff, 0xfe, 0x73, 0, 0x6b, 0, 0x75, 0])], 'stock.txt', { type: 'text/plain' });
    drop(utf16);
    expect(await screen.findByText(/UTF-16/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
  });

  it('the Import button waits for something to import', () => {
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled();
    paste('sku,name\n');
    expect(screen.getByRole('button', { name: 'Import' })).toBeDisabled(); // a header alone is nothing to import
  });
});

describe('CsvImportModal — the import and its report', () => {
  it('sends the rows as they were pasted, then reports every row the server flagged', async () => {
    const importCsv = vi.spyOn(api, 'importCsv').mockResolvedValue({
      imported: 3,
      total: 5,
      errors: [
        { row: 5, name: 'Durians', sku: 'D-4', error: PRICE_NOT_A_NUMBER, imported: true },
        { row: 6, name: '', sku: 'E-5', error: SKU_NEEDS_A_NAME, imported: false },
      ],
      errors_more: 0,
    });
    const onDone = vi.fn();
    const onClose = vi.fn();
    render(<CsvImportModal storeId="s1" onClose={onClose} onDone={onDone} />);
    paste(CSV);
    await screen.findByText('5 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    // the caller's lists reload once the import has finished, whatever came of it
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(importCsv).toHaveBeenCalledTimes(1);
    expect(importCsv).toHaveBeenCalledWith('s1', CSV.replaceAll('\n', '\r\n'));
    expect(await screen.findByText('Imported 3 of 5 rows · 2 need attention')).toBeInTheDocument();
    const rows = screen.getAllByRole('row').map((r) => r.textContent);
    expect(rows.slice(1)).toEqual([
      expect.stringContaining('5Durians'), // row, then the product
      expect.stringContaining('6E-5'),
    ]);
    expect(screen.getByText(PRICE_NOT_A_NUMBER)).toBeInTheDocument();
    expect(screen.getByText(SKU_NEEDS_A_NAME)).toBeInTheDocument();
    // the dialog stays until the owner is done with the report
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a clean import says so, and has nothing to copy', async () => {
    vi.spyOn(api, 'importCsv').mockResolvedValue({ imported: 2, total: 2, errors: [], errors_more: 0 });
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste('sku,name\nA-1,Apples\nB-2,Beans');
    await screen.findByText('2 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Imported 2 of 2 rows.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy failed rows/ })).toBeNull();
  });

  it('"Copy failed rows" puts the flagged rows — the header, and only those rows — on the clipboard', async () => {
    const writeText = clipboard();
    vi.spyOn(api, 'importCsv').mockResolvedValue({
      imported: 3,
      total: 5,
      errors: [
        { row: 5, name: 'Durians', sku: 'D-4', error: PRICE_NOT_A_NUMBER, imported: true },
        { row: 6, name: '', sku: 'E-5', error: SKU_NEEDS_A_NAME, imported: false },
      ],
      errors_more: 0,
    });
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(CSV);
    await screen.findByText('5 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy failed rows as CSV' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    // the rows as the file had them, so they can be fixed and imported again
    expect(writeText).toHaveBeenCalledWith([HEADER, 'D-4,Durians,five,', 'E-5,,2,'].join('\r\n'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('when the clipboard cannot be reached, the rows are shown to copy by hand', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    // (jsdom has no execCommand either, so the old fallback cannot work: the rows must be shown)
    vi.spyOn(api, 'importCsv').mockResolvedValue({ imported: 4, total: 5, errors: [{ row: 6, name: '', sku: 'E-5', error: SKU_NEEDS_A_NAME, imported: false }], errors_more: 0 });
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(CSV);
    await screen.findByText('5 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy failed rows as CSV' }));
    // (a textarea shows every line ending as LF; what the clipboard would have got is CRLF)
    expect(await screen.findByLabelText(/Rows to copy/)).toHaveValue([HEADER, 'E-5,,2,'].join('\n'));
  });

  it('says how many flagged rows it could not list', async () => {
    vi.spyOn(api, 'importCsv').mockResolvedValue({ imported: 0, total: 700, errors: Array.from({ length: 500 }, (_, i) => ({ row: i + 2, name: '', sku: `X-${i}`, error: SKU_NEEDS_A_NAME, imported: false })), errors_more: 200 });
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(700));
    await screen.findByText('700 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Imported 0 of 700 rows · 700 need attention')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(501); // bounded: 500 rows and the header
    expect(screen.getByText(/200 more rows need attention/)).toBeInTheDocument();
  });

  it('a failure of the whole request is said plainly, and the import can be tried again', async () => {
    const importCsv = vi.spyOn(api, 'importCsv').mockRejectedValue(new ApiError(429, 'Too many requests'));
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(CSV);
    await screen.findByText('5 rows');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Too many requests')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
    expect(screen.queryByText(/need attention/)).toBeNull();
    importCsv.mockRestore();
  });
});

describe('CsvImportModal — a file too big for one request', () => {
  /** A server that answers each request from what it was sent: every row saved but the first, which it flags. */
  function batchServer() {
    const calls: string[] = [];
    const importCsv = vi.spyOn(api, 'importCsv').mockImplementation(async (_storeId, csv) => {
      calls.push(csv);
      const lines = csv.split('\r\n');
      const result: CsvImportResult = { imported: lines.length - 2, total: lines.length - 1, errors: [{ row: 2, name: '', sku: lines[1].split(',')[0], error: SKU_NEEDS_A_NAME, imported: false }], errors_more: 0 };
      return result;
    });
    return { calls, importCsv };
  }

  it('goes up in batches — the header on each, one at a time — and the report numbers rows as the file does', async () => {
    const { calls } = batchServer();
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(4_500));
    await screen.findByText(/4,500 rows in 3 batches/);
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 batches' }));
    expect(await screen.findByText('Imported 4,497 of 4,500 rows · 3 need attention')).toBeInTheDocument();

    // exact sizes, each with the header; nothing sent twice
    expect(calls.map((c) => c.split('\r\n'))).toEqual([expect.arrayContaining([HEADER]), expect.arrayContaining([HEADER]), expect.arrayContaining([HEADER])]);
    expect(calls.map((c) => c.split('\r\n').length - 1)).toEqual([2000, 2000, 500]);
    expect(calls[0].startsWith(`${HEADER}\r\nS-0,Item 0,0,\r\n`)).toBe(true);
    expect(calls[2].startsWith(`${HEADER}\r\nS-4000,Item 4000,4000,\r\n`)).toBe(true);
    // the server numbers rows from each batch's own header; the report counts from the file's
    const rows = screen.getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows[0]).toContain('2S-0');
    expect(rows[1]).toContain('2,002S-2000');
    expect(rows[2]).toContain('4,002S-4000');
  });

  it('sends one batch at a time: the next waits for the one before', async () => {
    const gates: ((r: CsvImportResult) => void)[] = [];
    const clean = { imported: 2000, total: 2000, errors: [], errors_more: 0 };
    const importCsv = vi.spyOn(api, 'importCsv').mockImplementation(() => new Promise<CsvImportResult>((resolve) => { gates.push(resolve); }));
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(4_000));
    await screen.findByText(/rows in 2 batches/);
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 batches' }));
    await waitFor(() => expect(importCsv).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Importing 0 of 4,000 rows… (batch 1 of 2)')).toBeInTheDocument();
    // a moment later nothing else has gone out: the first is still in flight
    await new Promise((r) => setTimeout(r, 20));
    expect(importCsv).toHaveBeenCalledTimes(1);
    gates[0](clean);
    await waitFor(() => expect(importCsv).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Importing 2,000 of 4,000 rows… (batch 2 of 2)')).toBeInTheDocument();
    gates[1](clean);
    expect(await screen.findByText('Imported 4,000 of 4,000 rows.')).toBeInTheDocument();
    importCsv.mockRestore();
  });

  it('a batch that fails is named, its rows are offered, and the batches after it still go', async () => {
    const writeText = clipboard();
    const { calls, importCsv } = batchServer();
    importCsv.mockImplementation(async (_storeId, csv) => {
      calls.push(csv);
      if (calls.length === 2) throw new ApiError(502, 'The server is having a moment');
      return { imported: csv.split('\r\n').length - 1, total: csv.split('\r\n').length - 1, errors: [], errors_more: 0 };
    });
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(4_500));
    await screen.findByText(/rows in 3 batches/);
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 batches' }));
    expect(await screen.findByText(/Batch 2 of 3 \(rows 2,002–4,001\) could not be imported: The server is having a moment/)).toBeInTheDocument();
    // batches 1 and 3 went in; batch 2 is the 2,000 rows that need attention
    expect(await screen.findByText('Imported 2,500 of 4,500 rows · 2,000 need attention')).toBeInTheDocument();
    expect(calls).toHaveLength(3);

    // the copy holds batch 2 and nothing the two completed batches already got
    fireEvent.click(screen.getByRole('button', { name: 'Copy failed rows as CSV' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0][0]).split('\r\n');
    expect(copied).toHaveLength(2_001);
    expect(copied[0]).toBe(HEADER);
    expect(copied[1]).toBe('S-2000,Item 2000,2000,');
    expect(copied.at(-1)).toBe('S-3999,Item 3999,3999,');
  });

  it('three failures in a row stop the import, and say which batches were never sent', async () => {
    const writeText = clipboard();
    const importCsv = vi.spyOn(api, 'importCsv').mockRejectedValue(new ApiError(401, 'Authentication required'));
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(6_500)); // 4 batches
    await screen.findByText(/rows in 4 batches/);
    fireEvent.click(screen.getByRole('button', { name: 'Import 4 batches' }));
    expect(await screen.findByText(/Import stopped/)).toBeInTheDocument();
    expect(importCsv).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/Batches 1–3 of 4 \(rows 2–6,001\) could not be imported: Authentication required/)).toBeInTheDocument();
    expect(screen.getByText(/Batch 4 of 4 \(rows 6,002–6,501\) was not sent/)).toBeInTheDocument();
    expect(screen.getByText('Imported 0 of 6,500 rows · 6,500 need attention')).toBeInTheDocument();
    // every row is still on offer — nothing was accepted
    fireEvent.click(screen.getByRole('button', { name: 'Copy failed rows as CSV' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0][0]).split('\r\n')).toHaveLength(6_501);
    importCsv.mockRestore();
  });

  it('"Stop" ends the import after the batch in flight, and nothing the server took is sent again', async () => {
    const writeText = clipboard();
    const gates: (() => void)[] = [];
    const importCsv = vi.spyOn(api, 'importCsv').mockImplementation(
      (_storeId, csv) => new Promise<CsvImportResult>((resolve) => { gates.push(() => resolve({ imported: csv.split('\r\n').length - 1, total: 0, errors: [], errors_more: 0 })); }),
    );
    render(<CsvImportModal storeId="s1" onClose={vi.fn()} />);
    paste(file(6_000)); // 3 batches
    await screen.findByText(/rows in 3 batches/);
    fireEvent.click(screen.getByRole('button', { name: 'Import 3 batches' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(importCsv).toHaveBeenCalledTimes(1));
    gates[0](); // the batch in flight comes back…
    expect(await screen.findByText(/Import stopped/)).toBeInTheDocument();
    // …and that is the end of it: the third never left
    expect(importCsv).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Batches 2–3 of 3 \(rows 2,002–6,001\) were not sent/)).toBeInTheDocument();
    expect(screen.getByText('Imported 2,000 of 6,000 rows · 4,000 need attention')).toBeInTheDocument();
    // the copy holds what never went — the two batches still to go — and none of the first
    fireEvent.click(screen.getByRole('button', { name: 'Copy failed rows as CSV' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = String(writeText.mock.calls[0][0]).split('\r\n');
    expect(copied).toHaveLength(4_001);
    expect(copied[1]).toBe('S-2000,Item 2000,2000,');
    expect(copied.at(-1)).toBe('S-5999,Item 5999,5999,');
    importCsv.mockRestore();
  });
});
