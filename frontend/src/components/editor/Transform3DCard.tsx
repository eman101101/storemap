/** The card that turns and resizes the fixture selected in the 3D view (the
 *  ⤢ toggle on the tool rail opens it). Dragging in 3D still moves it. */
import type { CSSProperties } from 'react';
import { oneTurn } from '../../lib/geometry';
import type { RectElement } from '../../types';
import { Field } from '../ui';

const CARD_STYLE: CSSProperties = {
  position: 'absolute', left: 12, bottom: 12, zIndex: 6, minWidth: 230,
  background: 'var(--card, #fff)', border: '1px solid var(--line)', borderRadius: 12,
  padding: 12, boxShadow: 'var(--shadow)', display: 'grid', gap: 8,
};

export function Transform3DCard({ element, onRotate, onResize }: {
  element: RectElement;
  /** turns the fixture to this many degrees, clockwise — any number; the page keeps it to one turn */
  onRotate: (deg: number) => void;
  /** a new footprint, kept about the fixture's centre */
  onResize: (width: number, depth: number) => void;
}) {
  const g = element.geom;
  const deg = oneTurn(g.rot);
  return (
    <div className="transform-card" style={CARD_STYLE}>
      <b style={{ fontSize: 12.5 }}>Transform · {element.label || element.type}</b>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
        Rotate
        <input type="range" min={0} max={359} step={5} value={deg} style={{ flex: 1 }} onChange={(e) => onRotate(Number(e.target.value))} />
        <b style={{ minWidth: 36, textAlign: 'right' }}>{deg}°</b>
        <button className="btn sm" title="Rotate 90° counter-clockwise" onClick={() => onRotate(g.rot - 90)}>↺</button>
        <button className="btn sm" title="Rotate 90° clockwise" onClick={() => onRotate(g.rot + 90)}>↻</button>
      </label>
      <div className="field-row">
        <Field label="Width (m)">
          <input className="input" type="number" step={0.25} min={0.2} value={Math.round(g.w * 100) / 100}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0.1) onResize(v, g.h); }} />
        </Field>
        <Field label="Depth (m)">
          <input className="input" type="number" step={0.25} min={0.2} value={Math.round(g.h * 100) / 100}
            onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v > 0.1) onResize(g.w, v); }} />
        </Field>
      </div>
      <span className="muted" style={{ fontSize: 11.5 }}>Dragging still moves the fixture — rotate &amp; resize here.</span>
    </div>
  );
}
