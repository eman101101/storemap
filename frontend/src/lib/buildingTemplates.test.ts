import { describe, it, expect } from 'vitest';
import { buildingTemplate } from './buildingTemplates';
import { VOCAB } from './vocab';

const inFloor = (el: { geom: unknown }, W: number, H: number) => {
  const g = el.geom as { x: number; y: number; w?: number; h?: number } | [number, number][];
  if (Array.isArray(g)) return g.every(([x, y]) => x >= 0 && x <= W && y >= 0 && y <= H);
  return g.x >= 0 && g.x + (g.w ?? 0) <= W && g.y >= 0 && g.y + (g.h ?? 0) <= H;
};

describe('building templates', () => {
  for (const kind of Object.keys(VOCAB)) {
    it(`${kind}: walls, an entrance, fixtures that fit the floor, labelled in its own words`, () => {
      const W = 30;
      const H = 24;
      const els = buildingTemplate(kind, 'f1', W, H);
      const types = new Set(els.map((e) => e.type));
      expect(types.has('wall')).toBe(true);
      expect(types.has('entrance')).toBe(true);
      expect(els.every((e) => e.floor_id === 'f1')).toBe(true);
      expect(els.every((e) => inFloor(e, W, H))).toBe(true);
      expect(new Set(els.map((e) => e.id)).size).toBe(els.length);
      expect(new Set(els.map((e) => e.z_index)).size).toBe(els.length);
      // z_index runs 0..n-1 so nothing stacks wrongly
      expect(els.map((e) => e.z_index).sort((a, b) => a - b)).toEqual(els.map((_, i) => i));
      // labels use the kind's vocabulary, never another kind's
      const v = VOCAB[kind as keyof typeof VOCAB];
      const labelled = els.filter((e) => e.type === 'shelf').map((e) => e.label);
      // a fixture is named by its aisle, zone or shelf word — the kind's choice
      for (const l of labelled) expect(l.startsWith(v.aisle) || l.startsWith(v.zone) || l.startsWith(v.shelf)).toBe(true);
      if (kind === 'warehouse') expect(labelled.some((l) => l.startsWith('Row'))).toBe(true);
      if (kind === 'library') expect(labelled.some((l) => l.startsWith('Stack'))).toBe(true);
      if (kind === 'store') expect(labelled.some((l) => l.startsWith('Aisle'))).toBe(true);
    });

    it(`${kind}: still fits a small floor`, () => {
      const els = buildingTemplate(kind, 'f1', 12, 10);
      expect(els.every((e) => inFloor(e, 12, 10))).toBe(true);
      expect(els.some((e) => e.type === 'entrance')).toBe(true);
    });
  }

  it('an unknown kind gets the store layout', () => {
    const els = buildingTemplate('spaceship', 'f1', 30, 24);
    expect(els.some((e) => e.type === 'shelf' && e.label.startsWith('Aisle'))).toBe(true);
  });

  it('the facility template is rooms off a corridor, with points of interest', () => {
    const els = buildingTemplate('facility', 'f1', 30, 20);
    expect(els.filter((e) => e.type === 'zone').length).toBeGreaterThanOrEqual(2);
    expect(els.some((e) => e.type === 'aisle' && e.label === 'Main corridor')).toBe(true);
    expect(els.filter((e) => e.type === 'poi').length).toBeGreaterThanOrEqual(2);
  });
});
