/** The maths of a gesture on the 2D map: a pan, a pinch, a fixture dragged or
 *  turned, a rect drawn. */
import { describe, it, expect } from 'vitest';
import {
  committedRect, draggedOffset, HANDLE_HALF_PX, handleInteraction, handleReach, movedVertex, panDrag, pinchViewport,
  rectBetween, resizePointer, rotatedPoly, rotatedRect, startPinch, zoomAbout,
} from './mapGestures';
import { rotateRectTo, screenToWorld, type Viewport, type WorldPt } from './geometry';
import { parseElement } from '../types';
import type { MapElement, PolyGeom } from '../types';

const rect = (r: { x: number; y: number; w: number; h: number; rot: number }): MapElement =>
  parseElement({ id: 'q', floor_id: 'f1', type: 'shelf', shape: 'rect', geometry: JSON.stringify(r), label: '', color: '', meta: '{}', z_index: 0 });
const line = (type: 'wall' | 'aisle', pts: number[][]): MapElement =>
  parseElement({ id: 'k', floor_id: 'f1', type, shape: 'polyline', geometry: JSON.stringify(pts), label: '', color: '', meta: '{}', z_index: 0 });
/** A point and a half-turn, to within rounding. */
const expectPoint = (got: WorldPt, x: number, y: number) => {
  expect(got.x).toBeCloseTo(x, 9);
  expect(got.y).toBeCloseTo(y, 9);
};

describe('zoomAbout — scaling the view about a point', () => {
  const vp: Viewport = { scale: 10, tx: -40, ty: 70 };
  const p = { x: 300, y: 200 };

  it('leaves whatever the map shows under that point under it', () => {
    const next = zoomAbout(vp, p, 25);
    expect(next).toEqual({ scale: 25, tx: 300 - (300 + 40) * 2.5, ty: 200 - (200 - 70) * 2.5 });
    expect(screenToWorld(p.x, p.y, next)).toEqual(screenToWorld(p.x, p.y, vp));
  });

  it('takes the scale as it is asked for — the zoom limits are whoever asks', () => {
    expect(zoomAbout(vp, p, 0.01).scale).toBe(0.01);
    expect(zoomAbout(vp, p, 500).scale).toBe(500);
  });
});

describe('panDrag — a drag on the open floor', () => {
  const vp = { scale: 10, tx: 100, ty: -50 };
  const start = { x: 200, y: 300 };

  it('carries the viewport by the pointer, each time from where the drag began', () => {
    expect(panDrag(vp, start, { x: 230, y: 280 })).toEqual({ vp: { scale: 10, tx: 130, ty: -70 }, moved: true });
    expect(panDrag(vp, start, { x: 195, y: 300 })).toEqual({ vp: { scale: 10, tx: 95, ty: -50 }, moved: true });
    expect(panDrag(vp, start, start)).toEqual({ vp, moved: false });
    expect(vp).toEqual({ scale: 10, tx: 100, ty: -50 }); // the viewport it began from is not touched
  });

  it('is a drag once the pointer has left its start by more than 4 px, both ways counted together', () => {
    expect(panDrag(vp, start, { x: 204, y: 300 }).moved).toBe(false); // exactly 4: still a click
    expect(panDrag(vp, start, { x: 204.01, y: 300 }).moved).toBe(true);
    expect(panDrag(vp, start, { x: 203, y: 302.5 }).moved).toBe(true); // neither way 4 px on its own
    expect(panDrag(vp, start, { x: 203, y: 301 }).moved).toBe(false); // 3 and 1 together: still a click
  });
});

describe('a pinch — two fingers zoom the map about where they began', () => {
  const vp = { scale: 10, tx: 100, ty: -50 };
  // two fingers 40 px across and 30 px down the page (50 px apart), in a canvas set 20 px along and 30 px down
  const box = { left: 20, top: 30 };
  const began = () => startPinch(vp, { x: 120, y: 80 }, { x: 160, y: 110 }, box);

  it('begins with the fingers’ spread, and the canvas point midway between them', () => {
    expect(began()).toEqual({ dist: 50, vp, mid: { x: 120, y: 65 } });
  });

  it('scales by how much further apart they are than they were, about that point — which stays put', () => {
    // twice as far apart: twice the zoom
    const wider = pinchViewport(began(), { x: 95, y: 65 }, { x: 195, y: 65 })!;
    expect(wider).toEqual({ scale: 20, tx: 120 - (120 - 100) * 2, ty: 65 - (65 + 50) * 2 });
    const { mid } = began();
    expect(screenToWorld(mid.x, mid.y, wider)).toEqual(screenToWorld(mid.x, mid.y, vp));
    // closer together: zoomed out the same way
    expect(pinchViewport(began(), { x: 120, y: 65 }, { x: 145, y: 65 })!.scale).toBe(5);
  });

  it('does not follow the fingers across the map: the same spread, moved, leaves the view as it was', () => {
    expect(pinchViewport(began(), { x: 220, y: 180 }, { x: 260, y: 210 })).toEqual(vp);
  });

  it('stays within the zoom limits', () => {
    const scale = (from: number, a: WorldPt, b: WorldPt) =>
      pinchViewport({ dist: 100, vp: { ...vp, scale: from }, mid: { x: 0, y: 0 } }, a, b)!.scale;
    expect(scale(50, { x: 0, y: 0 }, { x: 200, y: 0 })).toBe(60); // twice 50 would be past it
    expect(scale(50, { x: 0, y: 0 }, { x: 120, y: 0 })).toBe(60); // …and so would 60 itself, only just
    expect(scale(2, { x: 0, y: 0 }, { x: 25, y: 0 })).toBeCloseTo(1.2, 9); // a quarter of 2 would be under it
    expect(scale(10, { x: 0, y: 0 }, { x: 150, y: 0 })).toBe(15);
  });

  it('is nothing while the fingers began on one point', () => {
    const start = startPinch(vp, { x: 120, y: 80 }, { x: 120, y: 80 }, box);
    expect(start.dist).toBe(0);
    expect(pinchViewport(start, { x: 200, y: 65 }, { x: 20, y: 65 })).toBeNull();
  });
});

describe('draggedOffset — how far a dragged fixture has been carried', () => {
  it('is the pointer’s offset from the point it grabbed, on the grid', () => {
    expect(draggedOffset({ x: 3, y: 4.5 }, { x: 3.6, y: 4.5 }, 0.25)).toEqual({ x: 0.5, y: 0 });
    expect(draggedOffset({ x: 3, y: 4.5 }, { x: 4.6, y: 4.5 }, 0.25)).toEqual({ x: 1.5, y: 0 });
    expect(draggedOffset({ x: 3, y: 4.5 }, { x: 3, y: 3.9 }, 0.25)).toEqual({ x: 0, y: -0.5 });
  });

  it('snaps the offset, not where the pointer is: a fixture grabbed off the grid lands on the line nearest the pointer', () => {
    // grabbed 0.1 m off a metre line, let go 0.2 m past it: it is carried back 0.1 m, onto the line
    const back = draggedOffset({ x: 3.1, y: 4 }, { x: 3.3, y: 4 }, 1);
    expectPoint(back, -0.1, 0);
    // with no grid, it follows the pointer exactly
    expectPoint(draggedOffset({ x: 3.1, y: 4 }, { x: 3.3, y: 4.27 }, null), 0.2, 0.27);
  });
});

describe('drawing a rect', () => {
  const a = { x: 6, y: 5 };

  it('the draft runs from the anchor to the pointer, whichever way round', () => {
    expect(rectBetween(a, { x: 2, y: 9 })).toEqual({ x: 2, y: 5, w: 4, h: 4, rot: 0 });
    expect(rectBetween({ x: 2, y: 9 }, a)).toEqual({ x: 2, y: 5, w: 4, h: 4, rot: 0 });
    expect(rectBetween(a, { x: 7.5, y: 4 })).toEqual({ x: 6, y: 4, w: 1.5, h: 1, rot: 0 });
  });

  it('the fixture is what was drawn, where it was drawn', () => {
    expect(committedRect(a, { x: 2, y: 9 })).toEqual({ x: 2, y: 5, w: 4, h: 4, rot: 0 });
    expect(committedRect(a, { x: 7.5, y: 4 })).toEqual({ x: 6, y: 4, w: 1.5, h: 1, rot: 0 });
  });

  it('a click — both sides under 0.15 m — draws a shelf of the default size, 2 × 1 m', () => {
    expect(committedRect(a, { x: 6.1, y: 5.1 })).toEqual({ x: 6, y: 5, w: 2, h: 1, rot: 0 });
    expect(committedRect(a, a)).toEqual({ x: 6, y: 5, w: 2, h: 1, rot: 0 });
  });

  it('a line drawn along one axis is given 0.5 m across', () => {
    expect(committedRect(a, { x: 10, y: 5.1 })).toEqual({ x: 6, y: 5, w: 4, h: 0.5, rot: 0 });
    expect(committedRect(a, { x: 6.1, y: 9 })).toEqual({ x: 6, y: 5, w: 0.5, h: 4, rot: 0 });
    // 0.16 m across is already a side of its own
    const thin = committedRect(a, { x: 10, y: 5.16 });
    expect(thin.h).toBeCloseTo(0.16, 9);
    expect(thin.w).toBe(4);
  });
});

describe('handleInteraction — the gesture a press on a handle starts', () => {
  const w = { x: 12, y: 6 };

  it('on a rect: resizing by an edge or corner handle, turning it by its rotation handle', () => {
    const sel = rect({ x: 4, y: 2, w: 6, h: 2, rot: 30 });
    expect(handleInteraction(sel, 'nw', w)).toEqual({ kind: 'resize', id: 'q', handle: 'nw', orig: sel.geom, began: false });
    expect(handleInteraction(sel, 'e', w)).toEqual({ kind: 'resize', id: 'q', handle: 'e', orig: sel.geom, began: false });
    expect(handleInteraction(sel, 'rot', w)).toEqual({ kind: 'rotate', id: 'q', orig: sel.geom, began: false });
    // a rect has no other handles: any other name resizes it
    expect(handleInteraction(sel, 'p0', w)).toEqual({ kind: 'resize', id: 'q', handle: 'p0', orig: sel.geom, began: false });
  });

  it('on a split wall: an endpoint reshapes it, the mid-handle turns it about the middle of its ends', () => {
    const wall = line('wall', [[1, 1], [5, 9], [7, 2]]);
    expect(handleInteraction(wall, 'p0', w)).toEqual({ kind: 'move-vertex', id: 'k', index: 0, moved: false, began: false });
    expect(handleInteraction(wall, 'p1', w)).toEqual({ kind: 'move-vertex', id: 'k', index: 2, moved: false, began: false });
    // the pointer began at (9, 3): off the middle (4, 1.5) by 5 across and 1.5 down
    const turning = handleInteraction(wall, 'rot', { x: 9, y: 3 });
    expect(turning).toEqual({
      kind: 'rotate-poly', id: 'k', orig: [[1, 1], [5, 9], [7, 2]], center: { x: 4, y: 1.5 },
      startAngle: Math.atan2(1.5, 5), moved: false, began: false,
    });
    // it turns a copy: the wall's own points are left as they were
    expect((turning as { orig: PolyGeom }).orig).not.toBe(wall.geom);
    expect(wall.geom).toEqual([[1, 1], [5, 9], [7, 2]]);
  });

  it('nothing without a selected element, or for a handle that element does not have', () => {
    expect(handleInteraction(undefined, 'rot', w)).toBeNull();
    expect(handleInteraction(undefined, undefined, w)).toBeNull();
    const wall = line('wall', [[1, 1], [5, 9]]);
    expect(handleInteraction(wall, 'nw', w)).toBeNull(); // a wall drawn as a line has only its three handles
    expect(handleInteraction(wall, undefined, w)).toBeNull();
    // a wall drawn as a rect has a rect's handles; a line of any other kind has none at all
    expect(handleInteraction(rect({ x: 0, y: 0, w: 4, h: 2, rot: 0 }), 'p0', w)?.kind).toBe('resize');
    expect(handleInteraction(line('aisle', [[1, 1], [5, 9]]), 'rot', w)).toBeNull();
    const dot = parseElement({ id: 'd', floor_id: 'f1', type: 'entrance', shape: 'point', geometry: JSON.stringify({ x: 1, y: 1 }), label: '', color: '', meta: '{}', z_index: 0 });
    expect(handleInteraction(dot, 'rot', w)).toBeNull();
  });
});

describe('resizePointer — where a resize puts its pointer', () => {
  const w = { x: 4.3, y: 2.2 };

  it('on the grid while the rect lies square with the floor', () => {
    for (const rot of [0, 90, 180, 270, 360]) {
      expect(resizePointer({ x: 0, y: 0, w: 4, h: 2, rot }, w, 0.25)).toEqual({ x: 4.25, y: 2.25 });
    }
    // with no grid, the pointer itself
    expect(resizePointer({ x: 0, y: 0, w: 4, h: 2, rot: 90 }, w, null)).toEqual(w);
  });

  it('at an odd angle, the pointer itself — snapped to the world grid there, the rect’s own sides would land off it', () => {
    for (const rot of [45, 30, 12.5, 91, 359]) {
      expect(resizePointer({ x: 0, y: 0, w: 4, h: 2, rot }, w, 0.25)).toBe(w);
    }
  });
});

describe('rotatedRect — turning a rect by its handle', () => {
  const orig = { x: 0, y: 0, w: 4, h: 2, rot: 0 }; // its middle is at (2, 1)
  const turn = (to: WorldPt, steps: boolean) => rotatedRect(orig, to, steps).rot;

  it('points the rect at the pointer', () => {
    expect(rotatedRect(orig, { x: 12, y: 1 }, false)).toEqual(rotateRectTo(orig, { x: 12, y: 1 }));
    expect(turn({ x: 12, y: 1 }, false)).toBe(90); // due east of its middle
    expect(turn({ x: 2, y: 9 }, false)).toBeCloseTo(180, 9);
    expect(turn({ x: -5, y: 1 }, false)).toBeCloseTo(270, 9);
  });

  it('in steps of 15° while Shift is held', () => {
    // 100° round from the top — 10° past pointing east: followed freely, rounded up to 105° held
    const ten = { x: 12, y: 1 + 10 * Math.tan((10 * Math.PI) / 180) };
    expect(turn(ten, false)).toBeCloseTo(100, 9);
    expect(turn(ten, true)).toBe(105);
    expect(turn({ x: 12, y: 1 }, true)).toBe(90); // already on a step: left there
  });

  it('turns a copy around its own middle, leaving the rect it was given as it was', () => {
    const turned = rotatedRect(orig, { x: 2, y: 9 }, false);
    expect(turned).not.toBe(orig);
    expect(orig.rot).toBe(0);
    expect(turned).toMatchObject({ x: 0, y: 0, w: 4, h: 2 });
  });
});

describe('rotatedPoly — turning a split wall about the middle of its ends', () => {
  const orig: PolyGeom = [[2, 5], [4, 5]];
  const center = { x: 3, y: 5 };
  const ends = (got: PolyGeom, x0: number, y0: number, x1: number, y1: number) => {
    expectPoint({ x: got[0]![0], y: got[0]![1] }, x0, y0);
    expectPoint({ x: got[1]![0], y: got[1]![1] }, x1, y1);
  };

  it('by the angle from where the pointer began to where it is', () => {
    // begun due east of the middle (angle 0), now due south: a quarter turn, clockwise
    ends(rotatedPoly(orig, center, 0, { x: 3, y: 9 }), 3, 4, 3, 6);
    // begun south, now east: the quarter turn back
    ends(rotatedPoly(orig, center, Math.PI / 2, { x: 8, y: 5 }), 3, 6, 3, 4);
  });

  it('back where it began, the wall lies exactly as it did', () => {
    const same = rotatedPoly(orig, center, 0, { x: 8, y: 5 });
    expect(same).toEqual(orig);
    expect(same).not.toBe(orig); // …in a copy of its own
    expect(orig).toEqual([[2, 5], [4, 5]]);
  });
});

describe('movedVertex — dragging an endpoint of a line', () => {
  const wall = line('wall', [[1, 1], [5, 9], [7, 2]]);

  it('sets that point and leaves the rest; the element it came from is untouched', () => {
    const moved = movedVertex(wall, 2, { x: 7.25, y: 3 });
    expect(moved.geom).toEqual([[1, 1], [5, 9], [7.25, 3]]);
    expect(wall.geom).toEqual([[1, 1], [5, 9], [7, 2]]);
    expect(moved).not.toBe(wall);
    expect(movedVertex(wall, 0, { x: 0, y: 0 }).geom).toEqual([[0, 0], [5, 9], [7, 2]]);
  });

  it('is only for lines: anything else comes back as it went', () => {
    const shelf = rect({ x: 0, y: 0, w: 4, h: 2, rot: 0 });
    expect(movedVertex(shelf, 0, { x: 9, y: 9 })).toBe(shelf);
  });
});

describe('handleReach — how far a selection’s handle can be reached from', () => {
  // the corners of a shelf 10 m by 2 m, in metres: at 20 px to the metre, 200 px apart along it and 40 px across
  const corners = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 2 }, { x: 0, y: 2 }];

  it('with a mouse, a handle is what it shows', () => {
    expect(handleReach(corners, 20, HANDLE_HALF_PX, false)).toEqual([4.5, 4.5, 4.5, 4.5]);
  });

  it('under a finger the target spreads to 22 px each way — and never past 45 % of the way to the next handle, so no two meet', () => {
    // 40 px between the rows: 18 each way leaves 4 px between two targets
    expect(handleReach(corners, 20, 5.5, true)).toEqual([18, 18, 18, 18]);
    // 5 m apart (100 px): the full 22
    expect(handleReach([{ x: 0, y: 0 }, { x: 5, y: 0 }], 20, 5.5, true)).toEqual([22, 22]);
    // 0.4 m apart (8 px — a wall, zoomed out): never less than it shows — wider, the two would overlap
    expect(handleReach([{ x: 0, y: 0 }, { x: 0.4, y: 0 }], 20, 5.5, true)).toEqual([5.5, 5.5]);
    // a handle with no neighbour (a point’s turn handle): nothing to stay clear of
    expect(handleReach([{ x: 0, y: 0 }], 20, 6, true)).toEqual([22]);
  });

  it('is so many pixels, not metres: the same shelf zoomed in three times has room for the full target', () => {
    expect(handleReach(corners, 60, 5.5, true)).toEqual([22, 22, 22, 22]);
  });
});
