/**
 * Map panel: the selected element's properties.
 */
import { useEffect, useRef } from 'react';
import { TYPE_COLOR } from '../../lib/mapColors';
import type { Floor, MapElement, PolyGeom, Product } from '../../types';
import { placeGlyph, AISLE_ICON_CHOICES } from '../../lib/placeSymbols';
import { asNumber, elementLocked, isShelfRect, isTextLabel, labelHidden, labelScaleOf, metaOf, metaString, withGeom, type ElementBase } from '../../types';
import { bboxOf, elementPoints, oneTurn, translateElement } from '../../lib/geometry';
import { Field } from '../ui';
import type { EditMode } from './shared';
import { useFieldEdit } from './useFieldEdit';

/** A number field's value from the meta: the number stored (a digit string
 *  read as one), else empty. */
const fieldValue = (v: unknown): string | number => asNumber(v) ?? '';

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
  /** the floor's elements with this one changed. A held nudge arrow and a
   *  number typed in arrive as a gesture ('begin', 'live'… 'push' at its end —
   *  one step in the history); everything else as one change */
  onChange: (els: MapElement[], mode?: EditMode) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  /** Items the user pinned to this shelf (owned association, not geometry). */
  items?: Product[];
}) {
  const patch = (fields: Partial<ElementBase>) => {
    // B13: a label turned into a marker (a point of interest, a door) is no longer a label
    const unlabelled = fields.type && textLabel ? { meta: JSON.stringify({ ...metaOf(el), textOnly: undefined }) } : {};
    onChange(elements.map((e) => (e.id === el.id ? { ...e, ...fields, ...unlabelled } : e)));
  };
  /** B13: a text label — the Add label tool's point of interest that is its name alone */
  const textLabel = isTextLabel(el);
  // a label just placed is waiting for its name: its field takes the keyboard.
  // Not at once — the press that placed the label has a default of its own
  // (a mouse-down moves the focus to what it landed on, here the map) which
  // runs after this mounts. The frame after is past a mouse's; a finger's tap
  // is not over then: it makes a mouse-down, and a click, a moment later, so
  // the field takes the focus back once that click has been
  const nameField = useRef<HTMLInputElement>(null);
  const naming = textLabel && !el.label;
  useEffect(() => {
    if (!naming) return;
    const take = () => nameField.current?.focus();
    const frame = requestAnimationFrame(take);
    const until = performance.now() + 700;
    const clicked = () => {
      if (performance.now() < until) requestAnimationFrame(take);
    };
    window.addEventListener('click', clicked, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('click', clicked, true);
    };
  }, [naming]);
  /** the element replaced wholesale — a moved or turned one keeps its kind */
  const replace = (next: MapElement, mode?: EditMode) => onChange(elements.map((e) => (e.id === el.id ? next : e)), mode);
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
  // B14: nudge arrows — press-and-hold keeps stepping until release — and
  // the hold is one change in the history, from the element as it stood when
  // the press began
  const holdTimer = useRef<number | null>(null);
  const hold = useRef<{ el: MapElement; dx: number; dy: number; x: number; y: number; began: boolean } | null>(null);
  useEffect(() => () => { if (holdTimer.current) window.clearInterval(holdTimer.current); }, []);
  /** file the hold's latest place with `mode` */
  const nudge = (mode: EditMode) => {
    const h = hold.current;
    if (h) replace(translateElement(h.el, h.x, h.y), mode);
  };
  const stopNudge = () => {
    if (holdTimer.current) { window.clearInterval(holdTimer.current); holdTimer.current = null; }
    // the press is over: what it moved is filed once
    if (hold.current) {
      nudge('push');
      hold.current = null;
    }
  };
  const startNudge = (dx: number, dy: number) => {
    stopNudge();
    hold.current = { el, dx, dy, x: 0, y: 0, began: false };
    const step = () => {
      const h = hold.current!;
      h.x += h.dx;
      h.y += h.dy;
      nudge(h.began ? 'live' : 'begin');
      h.began = true;
    };
    step();
    holdTimer.current = window.setInterval(step, 130);
  };
  // a position or a turn typed in is one change for the whole visit to its field
  const setXBy = useFieldEdit((v: number, mode: EditMode) => replace(translateElement(el, v - pos.x, 0), mode), 'blur');
  const setYBy = useFieldEdit((v: number, mode: EditMode) => replace(translateElement(el, 0, v - pos.y), mode), 'blur');
  // a turn is typed for a rect alone, but a hook is taken on every render
  const setRotBy = useFieldEdit((v: number, mode: EditMode) => {
    if (el.shape !== 'rect') return;
    replace(withGeom(el, { ...el.geom, rot: oneTurn(v) }), mode);
  }, 'blur');
  const patchMeta = (fields: Record<string, unknown>) => {
    if (!shelfMeta) return;
    patch({ meta: JSON.stringify({ ...shelfMeta, ...fields }) });
  };
  // an aisle's icon: the user's pick (meta.icon) standing in front of the
  // name on the map, in the 3D disc, in hover cards and in search rows. Empty
  // = Auto — a glyph the label matches ("Dairy" → 🥛), or the plain disc.
  const aisleIcon = el.type === 'aisle' ? metaString(metaOf(el), 'icon', undefined) : undefined;
  const setAisleIcon = (icon?: string) =>
    patch({ meta: JSON.stringify({ ...metaOf(el), icon }) });
  const autoIcon = el.type === 'aisle' ? placeGlyph('aisle', el.label) : null;
  // label text scale + per-element hide: stored on the element meta, read by
  // both renderers
  const labelMeta = el.label ? metaOf(el) : null;
  const labelScale = labelMeta ? labelScaleOf(el) : 1;
  const hidden = !!labelMeta && labelHidden(el);
  const setLabelScale = (v: number) =>
    patch({ meta: JSON.stringify({ ...metaOf(el), labelScale: v }) });
  return (
    <div>
      <div className="panel-section">
        <h4>{textLabel ? 'Selected Label' : 'Selected Structure'}</h4>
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
              {/* a label is its name — there is nothing else of it to hide */}
              {!textLabel && (
                <button
                  type="button"
                  className={`btn sm ${hidden ? 'active' : ''}`}
                  aria-pressed={hidden}
                  title="Hide this element's own label on the map (2D and 3D) — a group pin's name label has its own toggle in the pin panel"
                  onClick={() => patch({ meta: JSON.stringify({ ...metaOf(el), labelHidden: hidden ? undefined : true }) })}
                >
                  Hide label
                </button>
              )}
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
        <Field label={textLabel ? 'Text' : 'Label'}>
          <input
            ref={nameField}
            className="input" value={el.label} maxLength={80}
            onChange={(e) => patch({ label: e.target.value })}
            placeholder={textLabel ? 'Type what it says' : el.type === 'shelf' ? 'Aisle 4 · Dairy' : ''}
          />
        </Field>
        {el.type === 'poi' && !textLabel && (
          <p style={{ margin: '0 0 10px' }}>
            <button
              type="button"
              className="btn sm"
              title="Draw this place's name alone, with no marker — what the Add label tool places"
              onClick={() => patch({ meta: JSON.stringify({ ...metaOf(el), textOnly: true }) })}
            >
              T Make it a label
            </button>
          </p>
        )}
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
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setXBy(v); }}
                />
              </Field>
              <Field label="Y (m)">
                <input
                  className="input" type="number" step={0.25}
                  value={Math.round(pos.y * 100) / 100}
                  onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setYBy(v); }}
                />
              </Field>
            </div>
            {el.shape === 'rect' && (() => {
              const g = el.geom;
              const setRot = (rot: number, mode?: EditMode) =>
                replace(withGeom(el, { ...g, rot: oneTurn(rot) }), mode);
              return (
                <div className="field-row" style={{ marginTop: 8 }}>
                  <Field label="Rotation (°)">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        className="input" type="number" step={5} min={-360} max={360}
                        value={oneTurn(g.rot)}
                        onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) setRotBy(v); }}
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
        if (elementLocked(el)) warns.push('Locked: unlock in the Outline list to drag it');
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
