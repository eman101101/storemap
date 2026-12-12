/**
 * Trace a photo (B11): the dialog that puts a photo of a floor plan under the
 * map. A photo is chosen, the plan's four corners are put where they belong,
 * and the plan is straightened to them — a phone camera sees a sheet of paper
 * as a trapezium, with the desk round it.
 *
 * An empty floor then takes the plan's shape, as wide as the owner says the
 * space is; a floor with things already on it keeps its size, and the photo is
 * stretched to it. What comes out of here is a photo of the plan alone: the
 * uploading and the floor are `onTrace`'s (EditorPage).
 */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Modal } from '../ui';
import { MAX_EDGE } from '../../lib/imageFormats';
import { insetQuad, planFloorSize, quadProblem, scaleQuad, straighten, straightenedSize, type Point, type Quad } from '../../lib/planPhoto';

const CORNERS = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
/** How a corner moves for each arrow key, in the photo's pixels: right and down grow. */
const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** A side of the plan shorter than this share of the photo's short side is too short to be meant. */
const LEAST_SIDE = 0.04;

export function PlanPhotoModal({
  floor, floorIsDrawn, onTrace, onClose,
}: {
  /** The floor the photo goes under: its width is the plan's unless the owner says another. */
  floor: { width_m: number; height_m: number };
  /** The floor already has things on it: it keeps its size, and the photo is stretched to it. */
  floorIsDrawn: boolean;
  /** Puts the straightened photo under the floor, and gives the floor `size` unless it is null. Rejects with the reason it could not. */
  onTrace: (photo: File, size: { width_m: number; height_m: number } | null) => Promise<void>;
  onClose: () => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  // the address of the photo as it is shown: the browser's own copy of the file, let go when the dialog is
  const shown = useRef<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  /** The photo's own size in pixels, once the browser has decoded it. */
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  /** The plan's corners in the photo's pixels — not as it is shown, so they survive the dialog being resized. */
  const [quad, setQuad] = useState<Quad | null>(null);
  const [widthM, setWidthM] = useState(String(floor.width_m));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const dragging = useRef<number | null>(null);

  /** The file as an address this page can show; the one shown before it is let go. */
  function show(next: File): string {
    if (shown.current) URL.revokeObjectURL(shown.current);
    shown.current = URL.createObjectURL(next);
    return shown.current;
  }
  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);

  const choose = (next: File) => {
    if (!next.type.startsWith('image/')) { setError(`“${next.name}” isn't a picture.`); return; }
    setError('');
    setNat(null);
    setQuad(null);
    setPhoto(show(next));
  };
  /** Back to asking for a photo: nothing of the one shown is kept. */
  const forget = () => {
    setPhoto(null);
    setNat(null);
    setQuad(null);
    setError('');
  };

  /** Where the pointer is in the photo's pixels. */
  const inPhoto = (e: ReactPointerEvent): Point => {
    const el = imgRef.current;
    const box = el?.getBoundingClientRect();
    if (!el || !box?.width || !nat) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(nat.w, ((e.clientX - box.left) / box.width) * nat.w)),
      y: Math.max(0, Math.min(nat.h, ((e.clientY - box.top) / box.height) * nat.h)),
    };
  };
  const setCorner = (i: number, p: Point) => setQuad((q) => (q ? (q.map((c, at) => (at === i ? p : c)) as Quad) : q));
  const press = (e: ReactPointerEvent, i: number) => {
    if (busy) return;
    e.preventDefault();
    // capture keeps the drag alive if the photo re-renders mid-gesture; a dead
    // pointer id (synthetic events, stale touches) just skips the capture
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* keep dragging */ }
    dragging.current = i;
  };
  const move = (e: ReactPointerEvent, i: number) => {
    if (dragging.current !== i || busy) return;
    setCorner(i, inPhoto(e));
  };
  const release = () => { dragging.current = null; };
  /** A corner moved by the keyboard: a pixel as the photo is shown, ten with Shift. */
  const nudge = (i: number, e: ReactKeyboardEvent) => {
    const by = NUDGE[e.key];
    if (!by || !nat || !quad || busy) return;
    e.preventDefault();
    const shownPx = (imgRef.current?.getBoundingClientRect().width || nat.w);
    const step = (e.shiftKey ? 10 : 1) * (nat.w / shownPx);
    setCorner(i, {
      x: Math.max(0, Math.min(nat.w, quad[i].x + by[0] * step)),
      y: Math.max(0, Math.min(nat.h, quad[i].y + by[1] * step)),
    });
  };

  const plan = nat && quad ? straightenedSize(quad) : null;
  const problem = quad && nat ? quadProblem(quad, LEAST_SIDE * Math.min(nat.w, nat.h)) : null;
  // the floor the photo makes — unless the floor keeps its own size
  const size = plan && !floorIsDrawn ? planFloorSize(Number(widthM) || floor.width_m, plan.w, plan.h) : null;

  const apply = async () => {
    const img = imgRef.current;
    if (!img || !nat || !quad || busy) return;
    setBusy('straighten');
    setError('');
    try {
      // the photo read at the size the upload keeps: nothing is worked out only to be thrown away
      const by = Math.min(1, MAX_EDGE / Math.max(nat.w, nat.h));
      const source = document.createElement('canvas');
      source.width = Math.max(1, Math.round(nat.w * by));
      source.height = Math.max(1, Math.round(nat.h * by));
      const ctx = source.getContext('2d');
      if (!ctx) throw new Error('This browser cannot work with photos.');
      ctx.drawImage(img, 0, 0, source.width, source.height);
      const pixels = ctx.getImageData(0, 0, source.width, source.height);
      // let “Straightening…” paint before the work starts
      await new Promise((done) => window.setTimeout(done, 30));
      const out = straighten(pixels, scaleQuad(quad, source.width / nat.w));
      const straight = document.createElement('canvas');
      straight.width = out.width;
      straight.height = out.height;
      const onto = straight.getContext('2d');
      if (!onto) throw new Error('This browser cannot work with photos.');
      const image = onto.createImageData(out.width, out.height);
      image.data.set(out.data);
      onto.putImageData(image, 0, 0);
      // PNG: the upload encodes once more (lib/image.ts), so this is not a lossy generation too
      const blob = await new Promise<Blob | null>((done) => straight.toBlob(done, 'image/png'));
      if (!blob) throw new Error('The photo could not be encoded.');
      setBusy('upload');
      await onTrace(new File([blob], 'floor-plan.png', { type: 'image/png' }), size);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The photo could not be used.');
      setBusy('');
    }
  };

  return (
    <Modal title="Trace a photo" onClose={busy ? () => {} : onClose} wide>
      {!photo ? (
        <div className="plan-intro">
          <p style={{ margin: '0 0 14px' }}>
            Have a photo of your floor plan — a drawing on paper, a plan on a screen? It goes under the map, and you draw
            your shelves over it.
          </p>
          <label className="btn primary block">
            Choose a photo
            <input
              type="file"
              accept="image/*"
              hidden
              aria-label="A photo of your floor plan"
              onChange={(e) => {
                const next = e.target.files?.[0];
                e.target.value = ''; // the same file may be chosen again
                if (next) choose(next);
              }}
            />
          </label>
          <p className="muted" style={{ fontSize: 12.5, margin: '12px 0 0' }}>
            A photo taken on a phone is straightened to the plan's corners first. Only the plan itself is uploaded.
          </p>
          {error && <div className="error-note" role="alert">{error}</div>}
        </div>
      ) : (
        <>
          <p className="muted" id="plan-corner-help" style={{ fontSize: 12.5, margin: '0 0 4px' }}>
            Drag the four corners to the edges of the plan — the floor as it is drawn, without the paper or the screen
            round it. On a keyboard, a corner moves with the arrow keys.
          </p>
          <div className="plan-wrap">
            <div className="plan-stage">
              <img
                ref={imgRef}
                src={photo}
                alt="Your floor plan"
                draggable={false}
                onLoad={(e) => {
                  const i = e.currentTarget;
                  if (!i.naturalWidth || !i.naturalHeight) { setError('That photo could not be opened.'); return; }
                  setNat({ w: i.naturalWidth, h: i.naturalHeight });
                  setQuad(insetQuad(i.naturalWidth, i.naturalHeight));
                  setError('');
                }}
                onError={() => setError('That photo could not be opened.')}
              />
              {nat && quad && (
                <>
                  <svg className="plan-outline" viewBox={`0 0 ${nat.w} ${nat.h}`} preserveAspectRatio="none" aria-hidden="true">
                    <path
                      d={`M0 0H${nat.w}V${nat.h}H0Z M${quad.map((p) => `${p.x} ${p.y}`).join('L')}Z`}
                      fill="rgba(20, 28, 22, 0.45)"
                      fillRule="evenodd"
                    />
                    <polygon
                      points={quad.map((p) => `${p.x},${p.y}`).join(' ')}
                      fill="none"
                      stroke="var(--green)"
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                  {quad.map((p, i) => (
                    <button
                      key={i}
                      type="button"
                      data-corner={i}
                      className="plan-corner"
                      aria-label={`${CORNERS[i]} corner of the plan`}
                      aria-describedby="plan-corner-help"
                      style={{ left: `${(p.x / nat.w) * 100}%`, top: `${(p.y / nat.h) * 100}%` }}
                      onPointerDown={(e) => press(e, i)}
                      onPointerMove={(e) => move(e, i)}
                      onPointerUp={release}
                      onPointerCancel={release}
                      onKeyDown={(e) => nudge(i, e)}
                    />
                  ))}
                </>
              )}
            </div>
          </div>
          {problem && <div className="error-note" role="alert">{problem}</div>}
          {floorIsDrawn ? (
            <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>
              This floor already has things on it, so it keeps its size ({floor.width_m} m × {floor.height_m} m) and the
              photo is stretched to fit.
            </p>
          ) : (
            <div className="plan-size">
              <label className="field plan-width">
                <span>How wide is this space?</span>
                <span className="plan-width-input">
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={500}
                    step={0.5}
                    value={widthM}
                    onChange={(e) => setWidthM(e.target.value)}
                  />
                  <span aria-hidden="true">m</span>
                </span>
              </label>
              {size && (
                <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>
                  The floor takes the photo's shape: <b>{size.width_m} m × {size.height_m} m</b>. An estimate will do —
                  the shelves go where the photo has them.
                </p>
              )}
            </div>
          )}
          {error && <div className="error-note" role="alert">{error}</div>}
          <div className="modal-actions plan-actions">
            <button type="button" className="btn ghost" disabled={!!busy} onClick={forget}>Choose another</button>
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => nat && setQuad(insetQuad(nat.w, nat.h, 0))}>
              Whole photo
            </button>
            <button type="button" className="btn primary" disabled={!!busy || !!problem} onClick={apply}>
              {busy === 'straighten' ? 'Straightening…' : busy === 'upload' ? 'Putting it under the map…' : 'Trace over it'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
