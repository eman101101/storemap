/**
 * Map panel: the selected element's properties.
 */
import { useEffect, useRef } from 'react';
import { TYPE_COLOR } from '../../lib/mapColors';
import type { Floor, MapElement, PolyGeom, Product } from '../../types';
import { placeGlyph, AISLE_ICON_CHOICES } from '../../lib/placeSymbols';
import { isShelfRect, metaOf, withGeom, type ElementBase } from '../../types';
import { bboxOf, elementPoints, translateElement } from '../../lib/geometry';
import { Field } from '../ui';

/** A number field's value from the meta: a number (or a digit string as
 *  seeded), else empty. */
const fieldValue = (v: unknown): string | number => (typeof v === 'number' || typeof v === 'string' ? v : '');

/** The same element half a metre down and right — what a duplicate is built
 *  from. It keeps its kind: a rect stays a rect. */
export function shiftGeom(el: MapElement): MapElement {
  if (el.shape === 'rect') return withGeom(el, { ...el.geom, x: el.geom.x + 0.5, y: el.geom.y + 0.5 });
  if (el.shape === 'point') return withGeom(el, { x: el.geom.x + 0.5, y: el.geom.y + 0.5 });
  return withGeom(el, el.geom.map(([x, y]) => [x + 0.5, y + 0.5] as [number, number]));
}

const TYPES_BY_SHAPE: Record<string, MapElement['type'][]> = {
  rect: ['shelf', 'wall', 'zone', 'aisle'],
  polyline: ['aisle', 'wall'],
  polygon: ['zone', 'shelf'],
  point: ['poi', 'entrance', 'exit'],
};

const TYPE_OPTIONS: Record<MapElement['type'], string> = {
  shelf: 'Shelf',
  wall: 'Wall',
  zone: 'Zone',
  aisle: 'Aisle',
  entrance: 'Entrance',
  exit: 'Exit',
  poi: 'Point of interest',
};

export function ElementPanel({
  el, floor, elements, onChange, onDelete, onDuplicate, items,
}: {
  el: MapElement;
  floor: Floor;
  elements: MapElement[];
  onChange: (els: MapElement[]) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  /** Items the user pinned to this shelf (owned association, not geometry). */
  items?: Product[];
}) {
  const patch = (fields: Partial<ElementBase>) =>
    onChange(elements.map((e) => (e.id === el.id ? { ...e, ...fields } : e)));
  /** the element replaced wholesale — a moved or turned one keeps its kind */
  const replace = (next: MapElement) => onChange(elements.map((e) => (e.id === el.id ? next : e)));
  const effColor = el.color || TYPE_COLOR[el.type];
  // the element's anchor for position display: rect/point use their own x/y,
  // polylines/polygons use their bounding-box corner
  const pos = (() => {
    if (el.shape === 'rect') {
      const g = el.geom;
      return { x: g.x, y: g.y };
    }
    if (el.shape === 'point') {
      const g = el.geom as { x: number; y: number };
      return { x: g.x, y: g.y };
    }
    const bb = bboxOf(elementPoints(el));
    return { x: bb.minX, y: bb.minY };
  })();
  const shelfItems = el.type === 'shelf' && items ? items : null;
  const shelfMeta = isShelfRect(el) ? metaOf(el) : null;
  // nudge arrows: press-and-hold keeps stepping until release
  const holdTimer = useRef<number | null>(null);
  const holdAcc = useRef({ x: 0, y: 0 });
  useEffect(() => () => { if (holdTimer.current) window.clearInterval(holdTimer.current); }, []);
  const startNudge = (dx: number, dy: number) => {
    holdAcc.current = { x: 0, y: 0 };
    const step = () => {
      holdAcc.current.x += dx;
      holdAcc.current.y += dy;
      replace(translateElement(el, holdAcc.current.x, holdAcc.current.y));
    };
    step();
    if (holdTimer.current) window.clearInterval(holdTimer.current);
    holdTimer.current = window.setInterval(step, 130);
  };
  const stopNudge = () => {
    if (holdTimer.current) { window.clearInterval(holdTimer.current); holdTimer.current = null; }
  };
  const patchMeta = (fields: Record<string, unknown>) => {
    if (!shelfMeta) return;
    patch({ meta: JSON.stringify({ ...shelfMeta, ...fields }) });
  };
  // an aisle's icon: the user's pick (meta.icon) standing in front of the
  // name on the map, in the 3D disc, in hover cards and in search rows. Empty
  // = Auto — a glyph the label matches ("Dairy" → 🥛), or the plain disc.
  const pickedIcon = el.type === 'aisle' ? metaOf(el).icon : undefined;
  const aisleIcon = typeof pickedIcon === 'string' ? pickedIcon : undefined;
  const setAisleIcon = (icon?: string) =>
    patch({ meta: JSON.stringify({ ...metaOf(el), icon }) });
  const autoIcon = el.type === 'aisle' ? placeGlyph('aisle', el.label) : null;
  // label text scale + per-element hide: stored on the element meta, read by
  // both renderers
  const labelMeta = el.label ? metaOf(el) : null;
  const labelScale = Number(labelMeta?.labelScale) || 1;
  const labelHidden = labelMeta?.labelHidden === true;
  const setLabelScale = (v: number) =>
    patch({ meta: JSON.stringify({ ...metaOf(el), labelScale: v }) });
  return (
    <div>
      <div className="panel-section">
        <h4>Selected Structure</h4>
        {labelMeta && (
          <div style={{ marginBottom: 12 }}>
            <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--ink-soft)', marginBottom: 5 }}>Label size</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div className="theme-seg" role="radiogroup" aria-label="Label size" style={{ maxWidth: 160 }}>
                {[['S', 1], ['M', 1.4], ['L', 1.9]].map(([lbl, v]) => (
                  <button
                    key={lbl as string}
                    type="button"
                    role="radio"
                    aria-checked={labelScale === v}
                    className={labelScale === v ? 'active' : ''}
                    style={{ fontSize: 11 * (v as number) }}
                    onClick={() => setLabelScale(v as number)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`btn sm ${labelHidden ? 'active' : ''}`}
                aria-pressed={labelHidden}
                title="Hide this element's own label on the map (2D and 3D) — a group pin's name label has its own toggle in the pin panel"
                onClick={() => patch({ meta: JSON.stringify({ ...metaOf(el), labelHidden: labelHidden ? undefined : true }) })}
              >
                Hide label
              </button>
            </div>
          </div>
        )}
        {el.type === 'aisle' && (
          <div style={{ marginBottom: 12 }}>
            <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--ink-soft)', marginBottom: 5 }}>
              Icon {autoIcon ? <span style={{ fontWeight: 400 }}>(auto: {autoIcon})</span> : null}
            </span>
            <div className="chips" style={{ maxWidth: 260 }}>
              <button
                type="button"
                className={`badge ${aisleIcon ? 'gray' : 'green'}`}
                aria-pressed={!aisleIcon}
                title="No own icon — use what the label matches, else the plain disc"
                onClick={() => setAisleIcon(undefined)}
              >
                Auto{autoIcon ? ` ${autoIcon}` : ''}
              </button>
              {AISLE_ICON_CHOICES.map((icon) => (
                <button
                  key={icon}
                  type="button"
                  className={`badge ${aisleIcon === icon ? 'green' : 'gray'}`}
                  aria-pressed={aisleIcon === icon}
                  onClick={() => setAisleIcon(aisleIcon === icon ? undefined : icon)}
                >
                  {icon}
                </button>
              ))}
            </div>
          </div>
        )}
        {shelfItems && (
          <div className="shelf-items">
            <span className="muted" style={{ fontSize: 12 }}>
              Items on this shelf ({shelfItems.length}) — moves with the shelf, never changed by it:
            </span>
            {shelfItems.length === 0 ? (
              <span className="muted" style={{ fontSize: 12 }}>nothing pinned here yet</span>
            ) : (
              <div className="chips">
                {shelfItems.map((it) => (
                  <span key={it.id} className="badge gray" title={it.name}>{it.name}</span>
                ))}
              </div>
            )}
          </div>
        )}
        <Field label="Type">
          <select className="select" value={el.type} onChange={(e) => patch({ type: e.target.value as MapElement['type'] })}>
            {TYPES_BY_SHAPE[el.shape].map((t) => (
              <option key={t} value={t}>{TYPE_OPTIONS[t] ?? t}</option>
            ))}
          </select>
        </Field>
        <Field label="Label">
          <input className="input" value={el.label} maxLength={80} onChange={(e) => patch({ label: e.target.value })} placeholder={el.type === 'shelf' ? 'Aisle 4 · Dairy' : ''} />
        </Field>
        <Field label="Colour">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="color" value={effColor} onChange={(e) => patch({ color: e.target.value })} style={{ width: 44, height: 32, border: '1px solid var(--line)', borderRadius: 8, background: '#fff' }} />
            {el.color && (
              <button className="btn sm" onClick={() => patch({ color: '' })}>Reset</button>
            )}
          </div>
        </Field>
      </div>
      <div className="panel-section">
        <h4>Position</h4>
        <div className="move-row">
          <div className="move-pad" role="group" aria-label="Nudge position — press and hold to keep moving">
            <span />
            <button onPointerDown={() => startNudge(0, -0.25)} onPointerUp={stopNudge} onPointerLeave={stopNudge} title="Nudge up — hold to keep moving">↑</button>
            <span />
            <button onPointerDown={() => startNudge(-0.25, 0)} onPointerUp={stopNudge} onPointerLeave={stopNudge} title="Nudge left — hold to keep moving">←</button>
            <span className="move-dot" />
            <button onPointerDown={() => startNudge(0.25, 0)} onPointerUp={stopNudge} onPointerLeave={stopNudge} title="Nudge right — hold to keep moving">→</button>
            <span />
            <button onPointerDown={() => startNudge(0, 0.25)} onPointerUp={stopNudge} onPointerLeave={stopNudge} title="Nudge down — hold to keep moving">↓</button>
            <span />
          </div>
          <div style={{ flex: 1 }}>
            <div className="field-row">
              <Field label="X (m)">
                <input
                  className="input" type="number" step={0.25}
                  value={Math.round(pos.x * 100) / 100}
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) replace(translateElement(el, v - pos.x, 0)); }}
                />
              </Field>
              <Field label="Y (m)">
                <input
                  className="input" type="number" step={0.25}
                  value={Math.round(pos.y * 100) / 100}
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) replace(translateElement(el, 0, v - pos.y)); }}
                />
              </Field>
            </div>
            {el.shape === 'rect' && (() => {
              const g = el.geom;
              const setRot = (rot: number) =>
                replace(withGeom(el, { ...g, rot: ((Math.round(rot) % 360) + 360) % 360 }));
              return (
                <div className="field-row" style={{ marginTop: 8 }}>
                  <Field label="Rotation (°)">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        className="input" type="number" step={5} min={-360} max={360}
                        value={Math.round(((g.rot % 360) + 360) % 360)}
                        onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setRot(v); }}
                      />
                      <button className="btn sm" title="Rotate 90° counter-clockwise" onClick={() => setRot(g.rot - 90)}>↺</button>
                      <button className="btn sm" title="Rotate 90° clockwise" onClick={() => setRot(g.rot + 90)}>↻</button>
                    </div>
                  </Field>
                </div>
              );
            })()}
          </div>
        </div>
      </div>
      {el.type === 'wall' && el.shape === 'polyline' && (() => {
        // Split-at-the-joints: the wall stays exactly where it is, but every
        // vertex-to-vertex piece becomes its own wall that can then be moved,
        // reshaped or deleted alone
        const pts = elementPoints(el);
        const pieces = Math.max(1, pts.length - 1);
        const canSplit = pts.length >= 3;
        return (
          <div className="panel-section">
            <h4>Split wall</h4>
            <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
              {canSplit
                ? `Cut this wall at its ${pts.length - 1} joints into ${pieces} segments — nothing moves; each piece can then be moved or reshaped on its own.`
                : 'This wall is a single straight segment — nothing to split.'}
            </p>
            <button
              type="button"
              className="btn sm"
              disabled={!canSplit}
              title="Divide the wall into per-segment walls, exactly in place"
              onClick={() => {
                const segs = pts.slice(0, -1).map((p, i) => [[p.x, p.y], [pts[i + 1].x, pts[i + 1].y]] as PolyGeom);
                const copies: MapElement[] = segs.map((seg, i) => ({
                  ...el,
                  id: crypto.randomUUID(),
                  geom: seg,
                  label: el.label ? `${el.label} · ${i + 1}` : '',
                }));
                onChange([...elements.filter((e) => e.id !== el.id), ...copies]);
              }}
            >
              ✂ Split into {pieces} wall{pieces === 1 ? '' : 's'}
            </button>
          </div>
        );
      })()}
      {shelfMeta && (
        <div className="panel-section">
          <h4>Shelf layout</h4>
          <div className="field-row">
            <Field label="Bays">
              <input
                className="input" type="number" min={1} max={40}
                value={fieldValue(shelfMeta.bays)}
                placeholder="auto"
                onChange={(e) => patchMeta({ bays: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </Field>
            <Field label="Rows">
              <input
                className="input" type="number" min={1} max={8}
                value={fieldValue(shelfMeta.levels)}
                placeholder="4"
                onChange={(e) => patchMeta({ levels: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </Field>
            <Field label="Height (m)">
              <input
                className="input" type="number" step={0.1} min={0.3} max={3}
                value={fieldValue(shelfMeta.height)}
                placeholder="1.5"
                onChange={(e) => patchMeta({ height: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </Field>
          </div>
          <p className="muted" style={{ fontSize: 12.5 }}>
            Shoppers can tap this shelf on the public map to see its front view. Leave bays empty to divide evenly.
            Rows and height shape the 3D fixture; the planogram's Row height slider sizes the shelf drawing.
          </p>
        </div>
      )}
      {(() => {
        // B6: gentle, non-blocking geometry warnings
        const warns: string[] = [];
        const bb = bboxOf(elementPoints(el));
        if (bb.minX < 0 || bb.minY < 0 || bb.maxX > floor.width_m || bb.maxY > floor.height_m) {
          warns.push('Extends outside the floor bounds');
        }
        if (el.shape === 'rect') {
          const g = el.geom;
          if (g.w < 0.3 || g.h < 0.3) warns.push('Very small — may be hard to tap on phones');
        }
        try {
          if (metaOf(el).locked) warns.push('Locked: unlock in the Outline list to drag it');
        } catch { /* ignore */ }
        return warns.length ? (
          <div className="panel-section">
            {warns.map((w) => (
              <div key={w} className="warn-note">⚠ {w}</div>
            ))}
          </div>
        ) : null;
      })()}
      <div className="panel-section">
        <h4>Actions</h4>
        <div className="stack">
          <button className="btn" onClick={onDuplicate}>Duplicate</button>
          <button className="btn danger" onClick={onDelete}>Delete element</button>
        </div>
        <p className="muted" style={{ fontSize: 12.5 }}>
          Tip: press <b>R</b> to rotate 90°, <b>Del</b> to delete, hold <b>Shift</b> while rotating to snap 15°.
        </p>
      </div>
    </div>
  );
}
