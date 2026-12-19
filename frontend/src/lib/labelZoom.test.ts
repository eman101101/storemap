/** Labels by zoom (A16): the sections a floor is read in, and when each opens. */
import { describe, it, expect } from 'vitest';
import { LABEL_SECTIONS, LABEL_ZOOM, sectionAt, zoomFor } from './labelZoom';

describe('the sections, and the zoom each opens at', () => {
  it('are four, in the order they open: departments, aisles, sections, items', () => {
    expect(LABEL_SECTIONS.map((s) => s.id)).toEqual(['departments', 'aisles', 'sections', 'items']);
    expect(LABEL_SECTIONS.map((s) => s.steps[0]!.from)).toEqual([null, LABEL_ZOOM.aisles, LABEL_ZOOM.sections, LABEL_ZOOM.items]);
  });

  it('open at 3, 7, 14 and 24 pixels to a metre', () => {
    expect(LABEL_ZOOM).toEqual({ aisles: 3, signs: 7, sections: 14, items: 24 });
  });

  it("an aisle's is in two steps: its number, then what it holds", () => {
    const aisles = LABEL_SECTIONS.find((s) => s.id === 'aisles')!;
    expect(aisles.steps.map((step) => step.from)).toEqual([LABEL_ZOOM.aisles, LABEL_ZOOM.signs]);
    // every other section is one step
    expect(LABEL_SECTIONS.filter((s) => s.id !== 'aisles').every((s) => s.steps.length === 1)).toBe(true);
  });
});

describe('sectionAt — the section a zoom is in', () => {
  it('is departments at any zoom, and each section from its own zoom', () => {
    expect(sectionAt(0.5)).toBe('departments');
    expect(sectionAt(2.99)).toBe('departments');
    expect(sectionAt(3)).toBe('aisles');
    expect(sectionAt(13.99)).toBe('aisles');
    expect(sectionAt(14)).toBe('sections');
    expect(sectionAt(23.99)).toBe('sections');
    expect(sectionAt(24)).toBe('items');
    expect(sectionAt(300)).toBe('items');
  });

  it('the example stores at their full view, on a desktop: a big box is in its aisles, a corner shop in its items', () => {
    expect(sectionAt(13.1)).toBe('aisles'); // Walmart, 2D
    expect(sectionAt(8.0)).toBe('aisles'); // Walmart, 3D
    expect(sectionAt(5.0)).toBe('aisles'); // Home Depot, 3D
    expect(sectionAt(48.5)).toBe('items'); // the convenience store, 3D
  });
});

describe('zoomFor — where a jump to a section lands', () => {
  it('is the fitted view for departments, and a fifth past the zoom a section opens at for the rest', () => {
    expect(zoomFor('departments')).toBeNull();
    expect(zoomFor('aisles')).toBeCloseTo(3.6, 9);
    expect(zoomFor('sections')).toBeCloseTo(16.8, 9);
    expect(zoomFor('items')).toBeCloseTo(28.8, 9);
  });

  it('lands with its section open, a fifth past the zoom it opens at — not on its edge', () => {
    for (const section of LABEL_SECTIONS) {
      const to = zoomFor(section.id);
      const from = section.steps[0]!.from;
      if (to === null || from === null) continue;
      expect(sectionAt(to)).toBe(section.id);
      expect(to / from).toBeCloseTo(1.2, 9);
    }
  });
});
