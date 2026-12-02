import { useEffect, useState } from 'react';
import { api } from '../api';
import type { SearchAnalytics } from '../types';

/**
 * The store's search analytics: what shoppers looked for, what they found
 * (and what they didn't — the "not in store" list), and a day-by-day bar.
 * Pure SVG for the chart: no chart library for thirty bars.
 */
export function AnalyticsPanel({ storeId, onAddProduct }: { storeId: string; onAddProduct?: (name: string) => void }) {
  const [data, setData] = useState<SearchAnalytics | null>(null);
  const [days, setDays] = useState(30);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setData(null);
    api.searchAnalytics(storeId, days)
      .then((d) => { if (alive) { setData(d); setError(''); } })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : 'Could not load analytics'); });
    return () => { alive = false; };
  }, [storeId, days]);

  const maxDay = Math.max(1, ...(data?.daily.map((d) => d.searches) ?? []));

  return (
    <div className="panel-section">
      <div className="row-between" style={{ marginBottom: 8 }}>
        <h4 style={{ margin: 0 }}>Search analytics</h4>
        <select className="select" style={{ width: 110 }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>
      {error && <div className="error-note">{error}</div>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <div className="stat-row">
            <div className="stat"><b>{data.totalSearches}</b><span>searches</span></div>
            <div className="stat"><b>{data.clickRate}%</b><span>led to a pick</span></div>
            <div className="stat"><b>{data.notFound.length}</b><span>not in store</span></div>
          </div>

          {data.daily.length > 0 && (
            <svg className="chart" viewBox={`0 0 ${data.daily.length * 12} 60`} preserveAspectRatio="none" role="img" aria-label="Searches per day">
              {data.daily.map((d, i) => {
                const h = (d.searches / maxDay) * 48;
                const missH = (d.misses / maxDay) * 48;
                return (
                  <g key={d.day}>
                    <rect x={i * 12 + 2} y={56 - h} width={8} height={h} fill="var(--accent, #2f6f3e)" opacity={0.85}>
                      <title>{d.day}: {d.searches} searches, {d.misses} not found</title>
                    </rect>
                    {missH > 0 && <rect x={i * 12 + 2} y={56 - missH} width={8} height={missH} fill="#c0392b" opacity={0.75} />}
                  </g>
                );
              })}
            </svg>
          )}
          {data.daily.length === 0 && <p className="muted">No searches recorded in this period yet.</p>}
          <p className="muted" style={{ fontSize: 11.5, margin: '2px 0 10px' }}>
            <span className="swatch" style={{ background: 'var(--accent, #2f6f3e)' }} /> searches · <span className="swatch" style={{ background: '#c0392b' }} /> found nothing
          </p>

          {data.notFound.length > 0 && (
            <>
              <h4>Searched for, not in the store</h4>
              <p className="muted" style={{ fontSize: 12.5, margin: '0 0 6px' }}>
                Shoppers looked for these and found nothing — add the item or fix its name.
              </p>
              <ul className="analytics-list">
                {data.notFound.map((n) => (
                  <li key={n.q}>
                    <span className="analytics-q">{n.q}</span>
                    <span className="badge gray">{n.searches}×</span>
                    {onAddProduct && (
                      <button className="btn sm" onClick={() => onAddProduct(n.q)}>＋ Add as item</button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}

          {data.top.length > 0 && (
            <>
              <h4>Top searches</h4>
              <ul className="analytics-list">
                {data.top.map((t) => (
                  <li key={t.q}>
                    <span className="analytics-q">{t.q}</span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {t.searches}× · {t.hits ? `${t.hits} hit${t.hits === 1 ? '' : 's'}` : 'none'}
                      {t.clicks ? ` · ${t.clicks} picked` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data.top.length === 0 && <p className="muted">No searches recorded in this period yet.</p>}
        </>
      )}
    </div>
  );
}
