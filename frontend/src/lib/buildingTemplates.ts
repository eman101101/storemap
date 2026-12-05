/**
 * Starter maps per kind of place — walls, an entrance and the fixtures that
 * kind of building has, sized to the floor. Pure data in the editor's element
 * shape; the owner reshapes, renames and fills them in. Labels use the
 * kind's own vocabulary (a warehouse's rows are "Row 1", not "Aisle 1").
 */
import { makeElement, type MapElement } from '../types';
import { vocabFor, type StoreKind } from './vocab';

type Geom = MapElement['geom'];

/** Walls all the way round, an entrance on the front edge. */
function shell(floorId: string, W: number, H: number, entranceLabel: string): MapElement[] {
  const add = (type: MapElement['type'], shape: MapElement['shape'], geom: Geom, label = '') =>
    els.push(makeElement({ id: crypto.randomUUID(), floor_id: floorId, type, label, color: '', meta: '{}', z_index: 0 }, shape, geom));
  const els: MapElement[] = [];
  add('wall', 'rect', { x: 0, y: 0, w: W, h: 0.4, rot: 0 });
  add('wall', 'rect', { x: 0, y: H - 0.4, w: W, h: 0.4, rot: 0 });
  add('wall', 'rect', { x: 0, y: 0, w: 0.4, h: H, rot: 0 });
  add('wall', 'rect', { x: W - 0.4, y: 0, w: 0.4, h: H, rot: 0 });
  add('entrance', 'point', { x: W / 2, y: H - 1 }, entranceLabel);
  return els;
}

/** Rows of fixtures facing each other across a walkway — the shared shape of
 *  grocery aisles, warehouse rows and library stacks. */
function rows(floorId: string, els: MapElement[], W: number, H: number, v: ReturnType<typeof vocabFor>, opts: { len: number; gap: number; pitch: number; h: number; fixtureWord?: string }) {
  const add = (type: MapElement['type'], shape: MapElement['shape'], geom: Geom, label = '') =>
    els.push(makeElement({ id: crypto.randomUUID(), floor_id: floorId, type, label, color: '', meta: '{}', z_index: 0 }, shape, geom));
  const len = Math.min(W - 6, opts.len);
  const x0 = (W - len) / 2;
  const pairs = Math.max(1, Math.min(6, Math.floor((H - 6) / opts.pitch)));
  for (let i = 0; i < pairs; i++) {
    const y0 = 4 + i * opts.pitch;
    if (y0 + opts.h + opts.gap + opts.h > H - 3) break;
    const fw = opts.fixtureWord ?? v.aisle;
    add('shelf', 'rect', { x: x0, y: y0, w: len, h: opts.h, rot: 0 }, `${fw} ${i + 1}`);
    add('shelf', 'rect', { x: x0, y: y0 + opts.h + opts.gap, w: len, h: opts.h, rot: 0 }, `${fw} ${i + 1}`);
    add('aisle', 'polyline', [[x0, y0 + opts.h + opts.gap / 2], [x0 + len, y0 + opts.h + opts.gap / 2]], `${v.aisle} ${i + 1}`);
  }
}

/** Desks / stations arranged in blocks with corridors between them. */
function deskBlocks(floorId: string, els: MapElement[], W: number, H: number, v: ReturnType<typeof vocabFor>) {
  const add = (type: MapElement['type'], shape: MapElement['shape'], geom: Geom, label = '') =>
    els.push(makeElement({ id: crypto.randomUUID(), floor_id: floorId, type, label, color: '', meta: '{}', z_index: 0 }, shape, geom));
  const bw = 5.5; // a block of desks is 5.5 m wide
  const bh = 3.2;
  const cols = Math.max(1, Math.min(3, Math.floor((W - 8) / (bw + 2))));
  const rws = Math.max(1, Math.min(3, Math.floor((H - 8) / (bh + 2.5))));
  const x0 = (W - cols * bw - (cols - 1) * 2) / 2;
  for (let r = 0; r < rws; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * (bw + 2);
      const y = 4 + r * (bh + 2.5);
      if (y + bh > H - 3) break;
      add('shelf', 'rect', { x, y, w: bw, h: bh, rot: 0 }, `${v.zone} ${String.fromCharCode(65 + c)}${r + 1}`);
    }
    add('aisle', 'polyline', [[x0, 4 + r * (bh + 2.5) + bh + 1.25], [x0 + cols * bw + (cols - 1) * 2, 4 + r * (bh + 2.5) + bh + 1.25]], `${v.aisle} ${r + 1}`);
  }
  // rooms along the back wall
  const rooms = Math.max(1, Math.min(4, Math.floor((W - 4) / 5)));
  for (let i = 0; i < rooms; i++) {
    add('zone', 'rect', { x: 2 + i * 5, y: 1.2, w: 4.2, h: 3.4, rot: 0 }, i === 0 ? 'Meeting room' : `Room ${i + 1}`);
  }
}

/** The starter map for a kind. `store` is the editor's own blank-shelf
 *  template (blankShelfTemplate); the others are here. */
export function buildingTemplate(kind: StoreKind | string, floorId: string, W: number, H: number): MapElement[] {
  const v = vocabFor(kind);
  const els = shell(floorId, W, H, 'Entrance');
  switch (kind) {
    case 'warehouse':
      // long racks in tight rows, with a loading zone at the front
      rows(floorId, els, W, H, v, { len: Math.min(W - 6, 30), gap: 3.2, pitch: 5.6, h: 1.2 });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'zone', shape: 'rect', geom: { x: 2, y: H - 5, w: Math.min(W - 4, 12), h: 3, rot: 0 }, label: 'Loading / dispatch', color: '', meta: '{}', z_index: 0 });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'poi', shape: 'point', geom: { x: W / 2, y: H - 2.5 }, label: 'Pick station', color: '', meta: '{}', z_index: 0 });
      break;
    case 'library':
      rows(floorId, els, W, H, v, { len: Math.min(W - 6, 12), gap: 1.8, pitch: 3.9, h: 0.6, fixtureWord: v.shelf });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'zone', shape: 'rect', geom: { x: 2, y: H - 6, w: Math.min(W - 4, 9), h: 4, rot: 0 }, label: 'Reading area', color: '', meta: '{}', z_index: 0 });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'poi', shape: 'point', geom: { x: 2 + Math.min(W - 4, 9) + 2, y: H - 3 }, label: 'Service desk', color: '', meta: '{}', z_index: 0 });
      break;
    case 'office':
      deskBlocks(floorId, els, W, H, v);
      break;
    case 'pharmacy':
      rows(floorId, els, W, H, v, { len: Math.min(W - 6, 10), gap: 2, pitch: 4.2, h: 0.6 });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'poi', shape: 'point', geom: { x: W / 2, y: H - 4 }, label: 'Pharmacy counter', color: '', meta: '{}', z_index: 0 });
      els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'zone', shape: 'rect', geom: { x: 2, y: 1.2, w: 5, h: 3.6, rot: 0 }, label: 'Consultation room', color: '', meta: '{}', z_index: 0 });
      break;
    case 'facility':
      // rooms around a central corridor — a corridor with numbered rooms off it
      {
        const rooms = Math.max(2, Math.min(6, Math.floor((W - 8) / 5)));
        for (let i = 0; i < rooms; i++) {
          const x = 2 + i * 5;
          els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'zone', shape: 'rect', geom: { x, y: 1.2, w: 4.2, h: Math.max(3, H / 2 - 3), rot: 0 }, label: `Room ${101 + i}`, color: '', meta: '{}', z_index: 0 });
        }
        els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'aisle', shape: 'polyline', geom: [[2, H / 2], [W - 2, H / 2]], label: 'Main corridor', color: '', meta: '{}', z_index: 0 });
        els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'poi', shape: 'point', geom: { x: 2.6, y: H / 2 + 1 }, label: 'First aid', color: '', meta: '{}', z_index: 0 });
        els.push({ id: crypto.randomUUID(), floor_id: floorId, type: 'poi', shape: 'point', geom: { x: W - 2.6, y: H / 2 + 1 }, label: 'Elevator', color: '', meta: '{}', z_index: 0 });
      }
      break;
    default:
      rows(floorId, els, W, H, v, { len: 18, gap: 1.5, pitch: 4.9, h: 0.7 });
  }
  // z from the element's order — a running counter desynced the moment an
  // extra was pushed after a row helper had returned
  els.forEach((e, i) => { e.z_index = i; });
  return els;
}
