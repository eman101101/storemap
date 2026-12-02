import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { ItemReport } from '../types';

/**
 * The store's misplaced-item reports: shoppers said these items are not where
 * the map shows. Open ones first; Resolve once the map is fixed, Dismiss for
 * a report that is not one. Show on map jumps to the item's pin.
 */
export function ReportsPanel({ storeId, onShowProduct }: { storeId: string; onShowProduct?: (productId: string) => void }) {
  const [reports, setReports] = useState<ItemReport[] | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    api.reports(storeId)
      .then((r) => { setReports(r.reports); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load reports'));
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const setStatus = async (id: string, status: 'resolved' | 'dismissed') => {
    setBusyId(id);
    setError('');
    try {
      await api.setReportStatus(id, status);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the report');
    } finally {
      setBusyId(null);
    }
  };

  const open = reports?.filter((r) => r.status === 'open') ?? [];
  const closed = reports?.filter((r) => r.status !== 'open') ?? [];

  return (
    <div className="panel-section">
      <h4>Item reports</h4>
      <p className="muted" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
        Shoppers signed in to say these items are not where the map shows them.
      </p>
      {error && <div className="error-note">{error}</div>}
      {reports === null && !error && <p className="muted">Loading…</p>}
      {reports && open.length === 0 && <p className="muted">No open reports. Nice — the map matches the shelves.</p>}
      {open.length > 0 && (
        <ul className="report-list">
          {open.map((r) => (
            <li key={r.id} className="report-row">
              <div className="report-main">
                <b>{r.product_name}</b>
                {r.note && <span className="report-note">“{r.note}”</span>}
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {r.reporter_email ?? 'a shopper'} · {new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleDateString()}
                </span>
              </div>
              <div className="report-actions">
                {onShowProduct && (
                  <button className="btn sm" title="Show this item on the map" onClick={() => onShowProduct(r.product_id)}>📍 Map</button>
                )}
                <button className="btn sm primary" disabled={busyId === r.id} onClick={() => setStatus(r.id, 'resolved')}>✓ Fixed</button>
                <button className="btn sm" disabled={busyId === r.id} onClick={() => setStatus(r.id, 'dismissed')}>Dismiss</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <>
          <h4 style={{ marginTop: 14 }}>Handled</h4>
          <ul className="report-list">
            {closed.slice(0, 20).map((r) => (
              <li key={r.id} className="report-row handled">
                <div className="report-main">
                  <b>{r.product_name}</b>
                  <span className="muted" style={{ fontSize: 11.5 }}>
                    {r.status === 'resolved' ? '✓ fixed' : 'dismissed'} · {new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleDateString()}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
