/**
 * A16: the labels-by-zoom key. A floor is read in sections — its departments,
 * its aisles, the sections of its shelves, what is on them — and each opens
 * at a zoom (lib/labelZoom.ts). The key shows which is open where the map
 * stands, and takes the map to any of them: a shopper sees why the shelf
 * titles are not there yet, and an owner steps through the sections to check
 * that each reads.
 *
 * It sits above the zoom buttons in the map's right-edge column, on the 2D
 * and the 3D map alike. Its card opens to the left of the button, level with
 * it — the same way on a phone, where the column is the only room there is.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LABEL_SECTIONS, sectionAt, zoomFor, type LabelSection } from '../lib/labelZoom';

/** The sections a floor has, in the order they open: a shop with no aisles
 *  leaves them out, and a floor with no shelf titled has no sections. */
export function sectionsOfFloor({ aisles, sections, items }: { aisles: boolean; sections: boolean; items: boolean }): LabelSection[] {
  const has: Record<LabelSection, boolean> = { departments: true, aisles, sections, items };
  return LABEL_SECTIONS.map((s) => s.id).filter((id) => has[id]);
}

/**
 * The zoom a 3D map reports, frame by frame. It is kept in a ref — a moving
 * camera re-renders nothing — and only the section it is in is held in state,
 * and set again only when that changes.
 */
export function useReportedZoom() {
  const zoom = useRef(0);
  const [section, setSection] = useState<LabelSection>('departments');
  const report = useCallback((ppm: number) => {
    zoom.current = ppm;
    const at = sectionAt(ppm);
    setSection((was) => (was === at ? was : at));
  }, []);
  return { zoom, section, report };
}

export default function LabelZoomKey({
  current, sections, onZoomTo, onFit,
}: {
  /** the section the view is in now */
  current: LabelSection;
  /** the sections this floor has, in order (sectionsOfFloor) */
  sections: LabelSection[];
  /** take the map to a zoom — pixels to a metre */
  onZoomTo: (ppm: number) => void;
  /** take the map to its fitted view — where the departments are seen */
  onFit: () => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Escape, or a press anywhere else, puts the card away
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPress = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPress);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPress);
    };
  }, [open]);

  const go = (section: LabelSection) => {
    const to = zoomFor(section);
    if (to === null) onFit();
    else onZoomTo(to);
    setOpen(false);
  };

  // where a section stands from the one open now: after it, a step in; before it, a step out
  const place = (section: LabelSection) => Math.sign(sections.indexOf(section) - sections.indexOf(current));
  const status = (section: LabelSection): string => {
    const p = place(section);
    return p === 0 ? 'here' : p > 0 ? 'zoom in' : 'zoom out';
  };

  return (
    <div className="label-key" ref={root}>
      <button
        type="button"
        className="label-key-btn"
        aria-label="Labels by zoom"
        aria-expanded={open}
        title="Labels by zoom"
        onClick={() => setOpen((v) => !v)}
      >
        Aa
      </button>
      {open && (
        <div className="label-key-card" role="group" aria-label="Labels by zoom">
          <div className="label-key-title">Labels by zoom</div>
          {LABEL_SECTIONS.filter((s) => sections.includes(s.id)).map((s) => (
            <button
              key={s.id}
              type="button"
              className="label-key-row"
              aria-current={s.id === current ? 'true' : undefined}
              onClick={() => go(s.id)}
            >
              <span className="label-key-name">{s.name}</span>
              <span className="label-key-go">{status(s.id)}</span>
              <span className="label-key-what">{s.steps.map((step) => step.what).join(', ')}</span>
            </button>
          ))}
          <div className="label-key-note">Tap a section to zoom to it.</div>
        </div>
      )}
    </div>
  );
}
