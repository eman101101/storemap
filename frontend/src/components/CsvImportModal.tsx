/**
 * CsvImportModal — the one import dialog, opened from the editor's Products
 * panel and from the Stock page.
 *
 *  · A .csv/.txt file dropped on it, or CSV pasted into it, is previewed before
 *    anything is sent: which column feeds what, what is ignored, how many rows
 *    and how many requests — so a file with the wrong header is caught before
 *    it writes anything.
 *  · A file too big for one request goes up in batches, one at a time, each
 *    with the header repeated. A batch that went is never sent again.
 *  · Afterwards every row the server could not use as sent is listed with what
 *    to do about it, and can be copied out to fix and import again.
 */
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { api, type CsvImportResult, type CsvRowError } from '../api';
import { copyToClipboard, Field, Modal } from './ui';
import { CHUNK_ROWS, chunkCsv, previewCsv, parseCsv, toCsvText } from '../lib/csvPreview';
import { FEATURES } from '../lib/features';

const MB = 1048576;

/** The largest file read into the browser: room for about 270 bytes a row at 120,000 rows. */
export const MAX_FILE_BYTES = 32 * MB;

/** The most flagged rows the report's table draws. */
const SHOWN_ROWS = 500;

const number = (n: number) => n.toLocaleString('en-US');
const range = (first: number, last: number) => (first === last ? number(first) : `${number(first)}–${number(last)}`);

/** A request that did not get its rows in — sent and refused, or never sent. Rows are counted as the file's data rows, from 1. */
interface FailedBatch { batch: number; firstRow: number; lastRow: number; error: string; sent: boolean }

interface Report {
  imported: number;
  total: number;
  /** Numbered as a spreadsheet numbers them: the header is row 1. */
  errors: CsvRowError[];
  errorsMore: number;
  /** In batch order; the batches never sent are a tail. */
  failed: FailedBatch[];
  /** It did not run to the end. */
  halted: boolean;
  /** Why it was halted, when something stopped it. */
  stopped: string;
  /** The requests the file was cut into. */
  batches: number;
  /** The file as it was sent. */
  records: string[][];
  /** The rows to offer back: every flagged one, and every row of a batch that did not go in. */
  copyRows: number[];
}

export default function CsvImportModal({
  storeId, onClose, onDone, importer,
}: {
  storeId: string;
  onClose: () => void;
  /** An import has written something — so the caller reloads what it lists. */
  onDone?: () => void;
  /** The call that imports one request's worth (the editor's sandbox has its own answer). */
  importer?: (csv: string) => Promise<CsvImportResult>;
}) {
  const send = importer ?? ((csv: string) => api.importCsv(storeId, csv));
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState<'' | 'reading' | 'importing'>('');
  const [error, setError] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [copied, setCopied] = useState<'' | 'ok' | 'failed'>('');
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; batch: number; batches: number } | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const stopAfterThis = useRef(false);

  // The preview follows the text a moment later: a paste of 120,000 rows must
  // not be parsed on every keystroke.
  const shownText = useDeferredValue(text);
  const records = useMemo(() => parseCsv(shownText), [shownText]);
  const preview = useMemo(() => previewCsv(records), [records]);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    setReport(null);
    // the files owners actually have: a workbook is not CSV, and Excel's "Unicode text" is UTF-16
    if (/\.(xlsx?|xlsm|xlsb|ods|numbers)$/i.test(file.name)) {
      setError(`"${file.name}" is a spreadsheet workbook (Excel, Numbers, OpenDocument), not CSV — in your spreadsheet use Save as → CSV UTF-8, and drop that file.`);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`"${file.name}" is ${(file.size / MB).toFixed(1)} MB — the limit here is ${MAX_FILE_BYTES / MB} MB. Split it into smaller files.`);
      return;
    }
    setBusy('reading');
    try {
      const content = await file.text();
      if (content.includes('\u0000')) {
        setError(`"${file.name}" is saved as UTF-16 text, which cannot be read here — in your spreadsheet use Save as → CSV UTF-8, and drop that file.`);
        return;
      }
      setText(content);
      setFileName(file.name);
    } catch {
      setError(`Could not read "${file.name}".`);
    } finally {
      setBusy('');
    }
  };

  const run = async () => {
    const file = parseCsv(text);
    const batches = chunkCsv(file);
    if (!batches.length) return;
    stopAfterThis.current = false;
    setBusy('importing');
    setError('');
    setReport(null);
    setCopied('');
    const total = file.length - 1;
    const failed: FailedBatch[] = [];
    const errors: CsvRowError[] = [];
    let imported = 0;
    let errorsMore = 0;
    let inARow = 0;
    let halted = false;
    let stopped = '';
    let at = 0;
    for (; at < batches.length; at++) {
      setProgress({ done: at * CHUNK_ROWS, total, batch: at + 1, batches: batches.length });
      const rows = { batch: at + 1, firstRow: at * CHUNK_ROWS + 1, lastRow: Math.min((at + 1) * CHUNK_ROWS, total) };
      try {
        const answer = await send(toCsvText(batches[at]));
        imported += answer.imported;
        // the server numbers rows from each request's own header: count them from the file's
        const offset = at * CHUNK_ROWS;
        for (const e of answer.errors) errors.push({ ...e, row: e.row + offset });
        errorsMore += answer.errors_more;
        inARow = 0;
      } catch (err) {
        failed.push({ ...rows, error: err instanceof Error ? err.message : 'The request failed', sent: true });
        // three in a row is not a bad batch but a bad moment (signed out, offline): more requests will not fix it
        if (++inARow >= 3) {
          halted = true;
          stopped = '3 batches failed in a row';
          break;
        }
      }
      if (stopAfterThis.current && at + 1 < batches.length) {
        halted = true;
        break;
      }
    }
    // whatever was not dealt with never left
    for (let rest = at + 1; rest < batches.length; rest++) {
      failed.push({ batch: rest + 1, firstRow: rest * CHUNK_ROWS + 1, lastRow: Math.min((rest + 1) * CHUNK_ROWS, total), error: '', sent: false });
    }
    setProgress(null);
    setBusy('');
    // one request that did not go in is simply a failed import: say so, and leave the file to be tried again
    if (batches.length === 1 && failed.length === 1) {
      setError(failed[0].error);
      return;
    }
    // every flagged row, and every row of a batch that did not go in — never a row a completed batch already took
    const copyRows = new Set(errors.map((e) => e.row));
    for (const f of failed) for (let row = f.firstRow + 1; row <= f.lastRow + 1; row++) copyRows.add(row);
    setReport({ imported, total, errors, errorsMore, failed, halted, stopped, batches: batches.length, records: file, copyRows: [...copyRows].sort((a, b) => a - b) });
    if (imported > 0) onDone?.();
  };

  const copy = async () => {
    const csv = report?.copyRows.length ? toCsvText([report.records[0], ...report.copyRows.map((r) => report.records[r - 1])]) : '';
    setCopied((await copyToClipboard(csv)) ? 'ok' : 'failed');
  };

  return (
    <Modal title="Import products from CSV" onClose={() => { if (busy !== 'importing') onClose(); }} wide>
      {report ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <ReportView report={report} copied={copied} onCopy={copy} />
          <div className="modal-actions">
            <button type="button" className="btn primary" onClick={onClose}>Done</button>
          </div>
        </div>
      ) : busy === 'importing' && progress ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <p style={{ margin: 0 }}>
            Importing {number(progress.done)} of {number(progress.total)} rows… (batch {progress.batch} of {progress.batches})
          </p>
          <progress value={progress.done} max={Math.max(progress.total, 1)} style={{ width: '100%' }} />
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>
            Each batch is one request, sent in turn — keep this tab open until it finishes.
          </p>
          {progress.batches > 1 && (
            <div>
              <button type="button" className="btn sm" onClick={() => { stopAfterThis.current = true; }}>
                Stop
              </button>
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); run(); }}>
          <p className="muted" style={{ fontSize: 13 }}>
            Columns: <code>name</code>, <code>sku</code>, <code>barcode</code>, <code>brand</code>
            {FEATURES.price && <>, <code>price</code></>}
            {FEATURES.stock && <>, <code>quantity</code>, <code>minimum</code>, <code>supplier</code>, <code>cost</code></>} (aliases like <code>Product Name</code>
            {FEATURES.stock && <>, <code>Stock</code></>}
            {FEATURES.price && <>, <code>RRP</code></>} also work).
            Rows with a matching SKU update the existing product.
          </p>
          <div
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => { e.preventDefault(); setDragging(false); readFile(e.dataTransfer.files?.[0]); }}
            style={{
              border: `1px dashed ${dragging ? 'var(--green)' : 'var(--line)'}`,
              borderRadius: 10,
              padding: '12px 14px',
              textAlign: 'center',
              cursor: 'pointer',
              background: dragging ? 'var(--chip)' : undefined,
            }}
          >
            <strong>Drag a .csv or .txt file here</strong>
            <span className="muted"> or click to choose — up to {MAX_FILE_BYTES / MB} MB</span>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              hidden
              onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ''; }}
            />
          </div>
          <Field label="Paste CSV contents">
            <textarea
              className="input"
              rows={5}
              value={text}
              onChange={(e) => { setText(e.target.value); setFileName(''); }}
              placeholder={FEATURES.stock ? 'sku,name,quantity,price\nMILK-2,Oat Milk 1L,12,2.50' : FEATURES.price ? 'sku,name,price\nMILK-2,Oat Milk 1L,2.50' : 'sku,name\nMILK-2,Oat Milk 1L'}
            />
          </Field>

          {preview.columns.length > 0 && (
            <div className="panel-section" style={{ marginBottom: 0 }}>
              <h4>Columns</h4>
              <div style={{ display: 'grid', gap: 2, fontSize: 13 }}>
                {preview.columns.map((c, i) => (
                  <div key={i}>
                    {c.field ? (
                      <>
                        <span>{c.header.trim() || '(unnamed column)'} → {c.field}</span>
                        {c.backup && (
                          <span className="muted"> (only where {preview.columns.find((x) => x.field === c.field && !x.backup)?.header.trim()} is blank)</span>
                        )}
                      </>
                    ) : (
                      <span className="muted">{c.header.trim() || '(unnamed column)'} — ignored</span>
                    )}
                  </div>
                ))}
              </div>
              {preview.missingKey && (
                <div className="error-note" style={{ marginTop: 8 }}>
                  This file has neither a name nor a sku column — nothing new can be saved from it. Add a Name or SKU
                  column and import it again.
                </div>
              )}
              <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
                {number(preview.rows)} {preview.rows === 1 ? 'row' : 'rows'}
                {preview.batches > 1 && (
                  <> in {number(preview.batches)} batches — a request carries at most 4,999 rows, so the file goes up one batch at a time</>
                )}
              </p>
              {fileName && <p className="muted" style={{ fontSize: 13, margin: '2px 0 0' }}>{fileName}</p>}
              <div style={{ overflowX: 'auto', marginTop: 8 }}>
                <table className="stock-table">
                  <thead>
                    <tr>
                      {preview.columns.slice(0, 6).map((c, i) => <th key={i}>{c.header.trim() || '(unnamed column)'}</th>)}
                      {preview.columns.length > 6 && <th>…</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.map((r, i) => (
                      <tr key={i}>
                        {r.slice(0, 6).map((cell, j) => <td key={j}>{cell}</td>)}
                        {preview.columns.length > 6 && <td>…</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
                  First {preview.sample.length} of {number(preview.rows)} rows.
                </p>
              </div>
            </div>
          )}

          {error && <div className="error-note">{error}</div>}
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button className="btn primary" disabled={busy !== '' || preview.empty}>
              {preview.batches > 1 ? `Import ${number(preview.batches)} batches` : 'Import'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** What came of an import: the count, the batches that did not go in, the rows to fix — and the copy. */
function ReportView({ report, copied, onCopy }: { report: Report; copied: '' | 'ok' | 'failed'; onCopy: () => void }) {
  const failedRows = report.failed.reduce((n, f) => n + f.lastRow - f.firstRow + 1, 0);
  const attention = report.errors.length + report.errorsMore + failedRows;
  // runs of neighbouring batches that met the same fate read as one line
  const runs: { from: number; to: number; firstRow: number; lastRow: number; error: string; sent: boolean }[] = [];
  for (const f of report.failed) {
    const last = runs.at(-1);
    if (last && last.sent === f.sent && last.error === f.error && last.to + 1 === f.batch) {
      last.to = f.batch;
      last.lastRow = f.lastRow;
    } else {
      runs.push({ from: f.batch, to: f.batch, firstRow: f.firstRow, lastRow: f.lastRow, error: f.error, sent: f.sent });
    }
  }
  // the server lists 500 flagged rows a request; the table draws as many again over them all
  const unlisted = report.errors.length - Math.min(report.errors.length, SHOWN_ROWS) + report.errorsMore;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {report.halted ? (
        <div className="error-note">Import stopped{report.stopped ? ` — ${report.stopped}` : ''}.</div>
      ) : attention > 0 ? null : (
        <div className="ok-note" style={{ margin: 0 }}>Imported {number(report.imported)} of {number(report.total)} rows.</div>
      )}
      {attention > 0 && (
        <p style={{ margin: 0 }}>
          Imported {number(report.imported)} of {number(report.total)} rows · {number(attention)}{' '}
          {attention === 1 ? 'needs' : 'need'} attention
        </p>
      )}
      {report.halted && (
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>What went in stays in; the rest is in the copy below.</p>
      )}
      {runs.length > 0 && (
        <div style={{ display: 'grid', gap: 6 }}>
          {runs.map((run) => (
            <div className="error-note" key={run.from} style={{ margin: 0 }}>
              {run.from === run.to ? `Batch ${run.from}` : `Batches ${run.from}–${run.to}`} of {report.batches}{' '}
              (rows {range(run.firstRow + 1, run.lastRow + 1)}){' '}
              {run.sent ? `could not be imported: ${run.error}. Its rows are in the copy below.` : `${run.from === run.to ? 'was' : 'were'} not sent.`}
            </div>
          ))}
        </div>
      )}
      {report.errors.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="stock-table">
            <thead><tr><th>Row</th><th>Product</th><th>What to do</th></tr></thead>
            <tbody>
              {report.errors.slice(0, SHOWN_ROWS).map((e) => (
                <tr key={e.row}>
                  <td>{number(e.row)}</td>
                  <td>{e.name || e.sku || '—'}</td>
                  <td>{e.error}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {unlisted > 0 && (
            <p className="muted" style={{ fontSize: 13, margin: '6px 0 0' }}>
              …and {number(unlisted)} more rows need attention — fix these and import again, and the next ones come up.
            </p>
          )}
        </div>
      )}
      {report.copyRows.length > 0 && (
        <div>
          <p className="muted" style={{ fontSize: 13, margin: '0 0 6px' }}>
            {number(report.copyRows.length)} {report.copyRows.length === 1 ? 'row' : 'rows'} to import again — with what they need fixed.
          </p>
          <button type="button" className="btn sm" onClick={onCopy}>
            {copied === 'ok' ? 'Copied' : 'Copy failed rows as CSV'}
          </button>
          {copied === 'failed' && (
            <Field label="Rows to copy">
              <textarea className="input" rows={6} readOnly value={toCsvText([report.records[0], ...report.copyRows.map((r) => report.records[r - 1])])} />
            </Field>
          )}
        </div>
      )}
    </div>
  );
}
