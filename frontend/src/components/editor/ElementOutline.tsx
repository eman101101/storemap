/**
 * Element outline (B1).
 */
import { useState } from 'react';
import type { MapElement } from '../../types';
import { elementLocked, isTextLabel } from '../../types';

/** B13: how the list groups the floor: by kind, with a text label (the Add
 *  label tool's point of interest that is its name alone) apart from the markers. */
const groupOf = (el: MapElement): string => (isTextLabel(el) ? 'label' : el.type);

const TYPE_ICON: Record<string, string> = {
  shelf: '▬', wall: '▥', aisle: '⇢', zone: '▣', entrance: '⬆', exit: '⬇', poi: '★', label: 'T',
};

const TYPE_ORDER = ['shelf', 'wall', 'zone', 'aisle', 'entrance', 'exit', 'poi', 'label'];

const TYPE_LABEL: Record<string, string> = {
  shelf: 'Shelves', wall: 'Walls', zone: 'Zones', aisle: 'Aisles', entrance: 'Entrances', exit: 'Exits', poi: 'Points of interest', label: 'Labels',
};

export function ElementOutline({
  elements, onSelectEl, onToggleLock,
}: {
  elements: MapElement[];
  onSelectEl: (id: string) => void;
  onToggleLock: (id: string, locked: boolean) => void;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const isLocked = (el: MapElement) => {
    return elementLocked(el);
  };
  const filtered = elements.filter((el) =>
    `${el.label} ${groupOf(el)}`.toLowerCase().includes(q.toLowerCase())
  );
  const row = (el: MapElement) => (
    <div key={el.id} className={`outline-row ${isLocked(el) ? 'locked' : ''}`}>
      <button
        className="outline-pick"
        onClick={() => onSelectEl(el.id)}
        // named as it reads ("Dairy shelf"): its label and type would otherwise
        // be read as one run-together word
        aria-label={el.label ? `${el.label} ${groupOf(el)}` : isTextLabel(el) ? 'Label' : el.type}
        title={isLocked(el) ? 'Locked — click to select, unlock to drag' : el.label || (isTextLabel(el) ? 'Label' : el.type)}
      >
        <span aria-hidden>{TYPE_ICON[groupOf(el)] ?? '▪'}</span>
        <b>{el.label || (isTextLabel(el) ? 'Label' : el.type)}</b>
        <span className="muted">{isTextLabel(el) ? 'label' : el.type}</span>
      </button>
      <button
        className="btn sm ghost"
        aria-label={`${isLocked(el) ? 'Unlock' : 'Lock'} ${el.label || (isTextLabel(el) ? 'Label' : el.type)}`}
        title={isLocked(el) ? 'Unlock' : 'Lock (protect from accidental drags)'}
        onClick={() => onToggleLock(el.id, !isLocked(el))}
      >
        {isLocked(el) ? '🔒' : '🔓'}
      </button>
    </div>
  );

  const searching = q.trim().length > 0;
  const groups = TYPE_ORDER.filter((t) => elements.some((e) => groupOf(e) === t)).map((t) => ({
    type: t,
    items: filtered.filter((e) => groupOf(e) === t),
  }));

  return (
    <div className="panel-section">
      <h4>Outline · {elements.length} elements</h4>
      <input className="input" placeholder="Find elements…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="outline-list">
        {searching ? (
          <>
            {filtered.slice(0, 100).map(row)}
            {filtered.length > 100 && (
              <p className="muted" style={{ fontSize: 12 }}>…and {filtered.length - 100} more — keep typing to narrow.</p>
            )}
          </>
        ) : (
          groups.map((g) => (
            <div key={g.type} className="outline-group">
              <button
                className="outline-group-head"
                aria-expanded={open.has(g.type)}
                onClick={() =>
                  setOpen((prev) => {
                    const next = new Set(prev);
                    if (next.has(g.type)) next.delete(g.type);
                    else next.add(g.type);
                    return next;
                  })
                }
              >
                <span className={`outline-chev ${open.has(g.type) ? 'open' : ''}`} aria-hidden>▸</span>
                {TYPE_LABEL[g.type] ?? g.type}
                <span className="muted">{g.items.length}</span>
              </button>
              {open.has(g.type) && <div className="outline-group-items">{g.items.map(row)}</div>}
            </div>
          ))
        )}
        {!searching && filtered.length === 0 && (
          <p className="muted" style={{ fontSize: 12 }}>Nothing on this floor yet.</p>
        )}
      </div>
    </div>
  );
}
