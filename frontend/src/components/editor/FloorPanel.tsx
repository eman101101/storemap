/**
 * Map panel: the floor's properties.
 */
import { useState } from 'react';
import type { Floor } from '../../types';
import { Field, Modal } from '../ui';
import { WEEK_DAYS, type DayHours, type WeekDay, type WeekHours } from '../../lib/storeHours';
import { useEditorApi } from './shared';

export function AddFloorButton({ storeId, onCreated }: { storeId: string; onCreated: (f: Floor) => void }) {
  const api = useEditorApi();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { floor } = await api.addFloor(storeId, { name: name || undefined });
      onCreated(floor);
      setOpen(false);
      setName('');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="floor-tab floor-add" onClick={() => setOpen(true)} title="Add floor">＋</button>
      {open && (
        <Modal title="Add a floor" onClose={() => setOpen(false)}>
          <form onSubmit={submit}>
            <Field label="Floor name">
              <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Basement, Balcony…" />
            </Field>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn primary" disabled={busy}>{busy ? 'Adding…' : 'Add floor'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function FloorPanel({
  floor, onUpdated,
  bgOpacity, onBgOpacity, onChoosePhoto, onRemovePhoto, floorCount, onDeleted,
}: {
  floor: Floor;
  onUpdated: (f: Floor) => void;
  bgOpacity: number;
  onBgOpacity: (v: number) => void;
  /** Opens the tracing dialog (B11) — for a floor with no photo yet, or to put another in its place. */
  onChoosePhoto: () => void;
  onRemovePhoto: () => void;
  /** Floors on this store — the last one can't be deleted. */
  floorCount: number;
  onDeleted: () => void;
}) {
  const api = useEditorApi();
  const [name, setName] = useState(floor.name);
  const [w, setW] = useState(String(floor.width_m));
  const [h, setH] = useState(String(floor.height_m));
  const [busy, setBusy] = useState(false);
  // The form follows the floor it is given: when another floor is selected
  // the fields take its values. On the floor's id alone, and while rendering —
  // a save hands down the same floor with new values and must not overwrite
  // what the owner is typing.
  const [shownFloor, setShownFloor] = useState(floor.id);
  if (floor.id !== shownFloor) {
    setShownFloor(floor.id);
    setName(floor.name);
    setW(String(floor.width_m));
    setH(String(floor.height_m));
  }

  const saveProps = async () => {
    setBusy(true);
    try {
      const { floor: f } = await api.updateFloor(floor.id, {
        name: name || floor.name,
        width_m: Number(w) || floor.width_m,
        height_m: Number(h) || floor.height_m,
      });
      onUpdated(f);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="panel-section">
        <h4>Floor · {floor.name}</h4>
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={saveProps} />
        </Field>
        <div className="field-row">
          <Field label="Width (m)">
            <input className="input" type="number" min={1} max={500} step={0.5} value={w} onChange={(e) => setW(e.target.value)} onBlur={saveProps} />
          </Field>
          <Field label="Height (m)">
            <input className="input" type="number" min={1} max={500} step={0.5} value={h} onChange={(e) => setH(e.target.value)} onBlur={saveProps} />
          </Field>
        </div>
        <button className="btn block" disabled={busy} onClick={saveProps}>{busy ? 'Saving…' : 'Save floor settings'}</button>
      </div>

      <div className="panel-section">
        <h4>Floor plan photo</h4>
        {floor.background_url ? (
          <>
            <img
              className="plan-thumb"
              src={floor.background_url}
              alt="The floor plan this map is drawn over"
              draggable={false}
              onContextMenu={(e) => e.preventDefault()}
              style={{ width: '100%', borderRadius: 8, border: '1px solid var(--line)', opacity: bgOpacity }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <span className="muted" style={{ fontSize: 12 }}>How much shows</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={bgOpacity}
                aria-label="How much of the photo shows"
                onChange={(e) => onBgOpacity(Number(e.target.value))}
                style={{ flex: 1 }}
              />
            </div>
            <div className="stack" style={{ marginTop: 8 }}>
              <button className="btn sm" onClick={onChoosePhoto}>Replace photo</button>
              <button className="btn sm" onClick={onRemovePhoto}>Remove photo</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              A photo of your floor plan goes under the map to draw over. It is straightened to the plan's
              corners, and an empty floor takes the plan's shape.
            </p>
            <button className="btn block" onClick={onChoosePhoto}>Trace a photo…</button>
          </>
        )}
      </div>

      {floorCount > 1 && (
        <div className="panel-section">
          <h4>Danger zone</h4>
          <button
            className="btn danger"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Delete floor “${floor.name}” and everything on it?`)) return;
              setBusy(true);
              try {
                await api.deleteFloor(floor.id);
                onDeleted();
              } finally {
                setBusy(false);
              }
            }}
          >
            Delete this floor
          </button>
          <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>
            Removes the floor, its fixtures and the pins on it. The last remaining floor can’t be deleted.
          </p>
        </div>
      )}


    </div>
  );
}

const DAY_CAPS: Record<WeekDay, string> = {
  mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun',
};

export function DayHoursEditor({ value, onChange }: { value: WeekHours; onChange: (w: WeekHours) => void }) {
  const set = (d: WeekDay, patch: Partial<DayHours>) =>
    onChange({ ...value, [d]: { ...value[d], ...patch } });
  return (
    <div className="day-hours">
      {WEEK_DAYS.map((d) => {
        const day = value[d];
        return (
          <div key={d} className="day-hours-row">
            <label className="day-hours-day">
              <input
                type="checkbox"
                checked={!day.closed}
                onChange={(e) => set(d, { closed: !e.target.checked })}
                aria-label={`${DAY_CAPS[d]} open`}
              />
              <b>{DAY_CAPS[d]}</b>
            </label>
            {day.closed ? (
              <span className="muted" style={{ fontSize: 12.5 }}>Closed</span>
            ) : (
              <span className="day-hours-times">
                <input type="time" className="input" value={day.open} onChange={(e) => set(d, { open: e.target.value })} />
                <span aria-hidden>–</span>
                <input type="time" className="input" value={day.close} onChange={(e) => set(d, { close: e.target.value })} />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
