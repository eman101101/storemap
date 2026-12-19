/**
 * A16: labels by zoom — one rule for the 2D and the 3D map. A floor is read
 * in sections: from afar its departments; a step in, its aisles; nearer, the
 * sections of its shelves; nearest, what is on them. Each kind of label
 * belongs to a section, and a section opens at a zoom.
 *
 * A zoom is so many screen pixels to a metre of floor AT THE LABEL'S OWN
 * PLACE. The 2D map has the one number, its scale; a 3D map's floor is nearer
 * at the foot of the screen than at the top, and each of its labels is judged
 * where it lies. So the two maps agree about when a label comes in — and a
 * phone, whose map is smaller, opens each section a few steps later than a
 * desktop does.
 *
 * Where each opens was set against the example stores at their full view. An
 * aisle's name needs its strip to stand clear of its neighbours: three pixels
 * to a metre. What an aisle holds is the longer line, and in 3D it hangs over
 * the aisle wherever it will not lie along the strip: the full view of a
 * Home Depot in 3D is five pixels to a metre, and at that it wrote all its
 * signs over one another — from seven they read. A shelf's title needs the
 * shelf itself to be read by: Walmart's full view in 2D is thirteen pixels to
 * a metre, and showed every section at once; from fourteen the titles wait a
 * step, in either map. What is on a shelf waits until the shelf is wide
 * enough to hold a second line: twenty-four.
 *
 * A section opens only the KIND of label. Whether one is written where it
 * stands is still its own to settle — a title has to fit along its shelf, a
 * name has to clear what is already written.
 */

/** The zoom, in screen pixels to a metre of floor, at which each section opens. */
export const LABEL_ZOOM = { aisles: 3, signs: 7, sections: 14, items: 24 } as const;

export type LabelSection = 'departments' | 'aisles' | 'sections' | 'items';

/** A step of a section: the zoom it opens at and what it shows. */
export interface LabelStep { from: number | null; what: string }

export interface LabelSectionRule {
  id: LabelSection;
  name: string;
  /** its steps in the order they open — the first is the section itself */
  steps: readonly LabelStep[];
}

/** The sections in the order they open: what the key lists, and what the
 *  documents describe. */
export const LABEL_SECTIONS: readonly LabelSectionRule[] = [
  { id: 'departments', name: 'Departments', steps: [{ from: null, what: 'The store’s areas, named' }] },
  { id: 'aisles', name: 'Aisles', steps: [
    { from: LABEL_ZOOM.aisles, what: 'Each aisle’s number' },
    { from: LABEL_ZOOM.signs, what: 'and what it holds' },
  ] },
  { id: 'sections', name: 'Sections', steps: [{ from: LABEL_ZOOM.sections, what: 'The titles along the shelves' }] },
  { id: 'items', name: 'Items', steps: [{ from: LABEL_ZOOM.items, what: 'The names of what is on them' }] },
];

/** The section a zoom is in: the last of them whose first step is open. */
export function sectionAt(ppm: number): LabelSection {
  let open: LabelSection = 'departments';
  for (const section of LABEL_SECTIONS) {
    const from = section.steps[0]!.from;
    if (from !== null && ppm >= from) open = section.id;
  }
  return open;
}

/** A jump lands a fifth past the zoom a section opens at, so the section is
 *  plainly open where it lands and not on its edge. */
const JUMP_PAST = 1.2;

/** The zoom to jump to for a section: null for the one that is always open —
 *  the fitted view is where it is seen. A map never jumps below its own
 *  fitted view (a small shop is past every section at its full view). */
export function zoomFor(section: LabelSection): number | null {
  const from = LABEL_SECTIONS.find((s) => s.id === section)?.steps[0]!.from ?? null;
  return from === null ? null : from * JUMP_PAST;
}
