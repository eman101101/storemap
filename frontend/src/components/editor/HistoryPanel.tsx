/**
 * The history panel (the autosave changelog) and the sandbox's
 * device-save log.
 */
import { useEffect, useRef, useState } from 'react';
import { LocalSession } from '../../localStore';
import type { MapElement } from '../../types';
import { elementToRow, parseElement } from '../../types';
import { Modal } from '../ui';
import { useEditorApi } from './shared';

export function SandboxHistory({ session }: { session: LocalSession }) {
  const entries = [...session.log].reverse(); // newest first
  return (
    <div className="panel-section">
      <h4>Save log · this device</h4>
      <p className="muted" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
        Every change saved on this device, newest first.
      </p>
      {entries.length === 0 ? (
        <p className="muted" style={{ fontSize: 13 }}>No changes yet — draw something first.</p>
      ) : (
        <div className="products-scroll">
          {entries.map((e, i) => (
            <div key={`${e.ts}-${i}`} className="snapshot-item">
              <span className="snapshot-info">
                <b>{e.label}</b>
                <span>{new Date(e.ts).toLocaleTimeString()} · {e.elements} elements · {e.products} products</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function relTime(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} d ago`;
}

export function HistoryPanel({
  floorId, onRestore, currentElements,
}: {
  floorId: string;
  currentElements: MapElement[];
  onRestore: (els: MapElement[]) => void;
}) {
  const api = useEditorApi();
  const [snaps, setSnaps] = useState<{ id: string; element_count: number; created_at_ms: number }[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    api.floorSnapshots(floorId)
      .then((r) => setSnaps(r.snapshots))
      .catch((e) => setError(e.message || 'Could not load history'));
  };
  // The list is asked for once per floor. `load` is made anew on every render,
  // so it is read through a ref rather than depended on: a re-render must not
  // ask again, and a restore asks by hand.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    loadRef.current();
  }, [floorId]);

  const [diffFor, setDiffFor] = useState<{ id: string; summary: string[] } | null>(null);

  const restore = async (id: string) => {
    setBusyId(id);
    setError('');
    try {
      const { snapshot } = await api.floorSnapshot(floorId, id);
      // snapshots written before the floor_id fix may carry rows without it —
      // re-stamp so the editor's per-floor filter keeps every restored element
      // (without it the restore "succeeds" but the map shows nothing and the
      // next autosave would wipe the floor)
      onRestore(snapshot.elements.map((r) => parseElement({ ...r, floor_id: floorId })));
      setDiffFor(null);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore failed');
    } finally {
      setBusyId(null);
    }
  };

  /** B10: what restoring would change, before the user confirms. */
  const previewDiff = async (id: string, current: MapElement[]) => {
    setBusyId(id);
    try {
      const { snapshot } = await api.floorSnapshot(floorId, id);
      const cur = new Map(current.map((e) => [e.id, e]));
      const snapIds = new Set(snapshot.elements.map((e: { id: string }) => e.id));
      const added = [...snapIds].filter((k) => !cur.has(k)).length;
      const removed = [...cur.keys()].filter((k) => !snapIds.has(k)).length;
      const changed = snapshot.elements.filter((e: { id: string; geometry: unknown }) => {
        const c = cur.get(e.id);
        return c && elementToRow(c).geometry !== e.geometry;
      }).length;
      setDiffFor({ id, summary: [`${added} added`, `${removed} removed`, `${changed} moved`] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load snapshot');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div>
      <div className="panel-section">
        <div className="row-between">
          <h4 style={{ margin: 0 }}>Autosave history</h4>
          <button className="btn sm ghost" onClick={load}>↻ Refresh</button>
        </div>
        <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
          A snapshot is kept at most once a minute while you edit (max 20 per floor) — enough to
          recover from mistakes without slowing saves down.
        </p>
      </div>
      <div className="panel-section">
        {error && <div className="error-note">{error}</div>}
        {snaps === null ? (
          <p className="muted" style={{ fontSize: 13 }}>Loading…</p>
        ) : snaps.length === 0 ? (
          <p className="muted" style={{ fontSize: 13 }}>
            No autosaves yet — they appear about a minute after you start editing.
          </p>
        ) : (
          snaps.map((snap, i) => (
            <div className="snapshot-item" key={snap.id}>
              <div className="snapshot-info">
                <b>{i === 0 ? 'Latest' : relTime(snap.created_at_ms)}</b>
                <span>{snap.element_count} element{snap.element_count === 1 ? '' : 's'}</span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {new Date(snap.created_at_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <button className="btn sm" disabled={busyId === snap.id} onClick={() => previewDiff(snap.id, currentElements)}>
                {busyId === snap.id ? 'Loading…' : '↩ Restore'}
              </button>
            </div>
          ))
        )}
      </div>
      {diffFor && (() => {
        const snap = snaps?.find((s) => s.id === diffFor.id);
        return (
          <Modal title="Restore this snapshot?" onClose={() => setDiffFor(null)}>
            <p style={{ margin: '0 0 6px' }}>
              Snapshot from{' '}
              <b>{snap ? new Date(snap.created_at_ms).toLocaleString() : 'just now'}</b>
              {snap ? ` — ${snap.element_count} element${snap.element_count === 1 ? '' : 's'}` : ''}
            </p>
            <p className="muted" style={{ margin: '0 0 6px' }}>
              vs now: {diffFor.summary.join(' · ')}
            </p>
            <p className="muted" style={{ fontSize: 12.5, margin: '0 0 4px' }}>
              Your current map will be replaced by this snapshot.
            </p>
            <div className="modal-actions">
              <button className="btn ghost" onClick={() => setDiffFor(null)}>Cancel</button>
              <button className="btn primary" disabled={busyId === diffFor.id} onClick={() => restore(diffFor.id)}>
                {busyId === diffFor.id ? 'Restoring…' : 'Restore'}
              </button>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}
