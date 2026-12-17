/** The place markers' icons: the path strings every icon is written in, read
 *  for a canvas and stroked at any size (lib/markerIcons). */
import { describe, expect, it } from 'vitest';
import { MARKER_ICONS, MARKER_SIZE, readIcon, strokeIcon } from './markerIcons';

/** A canvas that only records where the pen goes. */
function recordingCanvas() {
  const ops: { op: string; args: number[] }[] = [];
  const ctx = {
    beginPath: () => { ops.push({ op: 'beginPath', args: [] }); },
    moveTo: (x: number, y: number) => { ops.push({ op: 'moveTo', args: [x, y] }); },
    lineTo: (x: number, y: number) => { ops.push({ op: 'lineTo', args: [x, y] }); },
    arc: (...args: number[]) => { ops.push({ op: 'arc', args }); },
    closePath: () => { ops.push({ op: 'closePath', args: [] }); },
    stroke: () => { ops.push({ op: 'stroke', args: [] }); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

const lines = (ops: { op: string; args: number[] }[]) => ops.filter((o) => o.op === 'moveTo' || o.op === 'lineTo').map((o) => [o.op, ...o.args]);

describe('readIcon — SVG path data read for a canvas', () => {
  it('lines land as written: across and down, relative or not, with the letter left out of a run', () => {
    expect(readIcon('M10 17l5-5-5-5').flatMap((s) => [s.start, ...s.steps.map((k) => (k as { to: [number, number] }).to)])).toEqual([[10, 17], [15, 12], [10, 7]]);
    expect(readIcon('M12 16v-4')[0].steps).toEqual([{ to: [12, 12] }]);
    expect(readIcon('M12 8h.01')[0].steps).toEqual([{ to: [12.01, 8] }]);
    // an absolute move and a relative one after it, each pair its own sub-path
    const two = readIcon('M3 4h2m3 0h2');
    expect(two.map((s) => [s.start, ...s.steps.map((k) => (k as { to: [number, number] }).to)])).toEqual([[[3, 4], [5, 4]], [[8, 4], [10, 4]]]);
  });

  it('an absolute line keeps the height it is at; a close returns the pen to the start', () => {
    const [sub] = readIcon('M6.5 7.5H17V16h-3z');
    expect([sub!.start, ...sub!.steps.map((k) => (k as { to: [number, number] }).to)]).toEqual([[6.5, 7.5], [17, 7.5], [17, 16], [14, 16]]);
    expect(sub!.closed).toBe(true);
    // after the close, the pen is where the sub-path began: the next move is relative to that
    expect(readIcon('M3 3L4 4zm0 1l1 0')[1]).toMatchObject({ start: [3, 4], steps: [{ to: [4, 4] }] });
  });

  it('an arc is placed where SVG puts it — its flags read tight against what follows them', () => {
    const [sub] = readIcon('M2.5 7a1.5 1.5 0 0 1 1.5-1.5');
    expect(sub!.steps).toEqual([{ arc: { at: [4, 7], r: 1.5, from: Math.PI, to: -Math.PI / 2, sweep: true } }]);
    // two half turns make the wheels' circles, the second setting off where the first ended
    const [wheel] = readIcon('M9.5 20.4a1.1 1.1 0 1 0 0-2.2 1.1 1.1 0 0 0 0 2.2Z');
    const arcs = wheel!.steps.map((k) => (k as { arc: { at: [number, number]; r: number } }).arc);
    for (const [x, y] of arcs.map((a) => a.at)) {
      expect(x).toBeCloseTo(9.5, 9);
      expect(y).toBeCloseTo(19.3, 9);
    }
    expect(arcs.map((a) => a.r)).toEqual([1.1, 1.1]);
    expect(wheel!.closed).toBe(true);
  });

  it('a command it does not read is stepped over, whole, and drawing goes on at the next letter', () => {
    const read = readIcon('M3 3c1 1 2 2 3 3L9 9');
    expect(read).toHaveLength(1);
    expect(read[0]!.steps).toEqual([{ to: [9, 9] }]);
  });
});

describe('the icons', () => {
  it('every one stays in its 24 × 24 box, has something to draw, and each of its arcs begins on its own circle', () => {
    for (const [name, icon] of Object.entries(MARKER_ICONS)) {
      expect(icon.paths.length, name).toBeGreaterThan(0);
      for (const sub of icon.paths) {
        expect(sub.steps.length, name).toBeGreaterThan(0);
        let pen = sub.start;
        for (const step of sub.steps) {
          if ('to' in step) {
            pen = step.to;
          } else {
            const { at, r } = step.arc;
            expect(Math.hypot(pen[0] - at[0], pen[1] - at[1]), name).toBeCloseTo(r, 6);
            pen = [at[0] + r * Math.cos(step.arc.to), at[1] + r * Math.sin(step.arc.to)];
          }
        }
        for (const [x, y] of [sub.start, ...sub.steps.filter((k) => 'to' in k).map((k) => (k as { to: [number, number] }).to)]) {
          expect(x, name).toBeGreaterThanOrEqual(0);
          expect(x, name).toBeLessThanOrEqual(24);
          expect(y, name).toBeGreaterThanOrEqual(0);
          expect(y, name).toBeLessThanOrEqual(24);
        }
      }
    }
  });

  it('the entrance is a step larger than every other place', () => {
    expect(MARKER_SIZE.entrance.r).toBeGreaterThan(MARKER_SIZE.place.r);
    expect(MARKER_SIZE.entrance.box).toBeGreaterThan(MARKER_SIZE.place.box);
  });
});

describe('strokeIcon — onto a canvas at any size', () => {
  it('a cross at 24 px is its own box; at 12 px, moved and halved about the point it is given', () => {
    const whole = recordingCanvas();
    strokeIcon(whole.ctx, MARKER_ICONS['first-aid'], 0, 0, 24);
    expect(whole.ops.filter((o) => o.op === 'stroke')).toHaveLength(1);
    expect(whole.ops[0]!.op).toBe('beginPath');
    expect(lines(whole.ops)).toEqual([['moveTo', 12, 5], ['lineTo', 12, 19], ['moveTo', 5, 12], ['lineTo', 19, 12]]);

    const half = recordingCanvas();
    strokeIcon(half.ctx, MARKER_ICONS['first-aid'], 10, 20, 12);
    expect(lines(half.ops)).toEqual([['moveTo', 16, 22.5], ['lineTo', 16, 29.5], ['moveTo', 12.5, 26], ['lineTo', 19.5, 26]]);
  });

  it('an arc is a canvas arc: its centre and radius scaled with the rest, turned the way SVG sweeps it', () => {
    const c = recordingCanvas();
    strokeIcon(c.ctx, MARKER_ICONS.atm, 0, 0, 24);
    expect(c.ops.find((o) => o.op === 'arc')!.args).toEqual([4, 7, 1.5, Math.PI, -Math.PI / 2, false]);
    // …and the other way round when SVG sweeps it the other way: a cart's
    // wheel, a circle of two half turns taken counter-clockwise
    const w = recordingCanvas();
    strokeIcon(w.ctx, MARKER_ICONS.cart, 0, 0, 24);
    const wheels = w.ops.filter((o) => o.op === 'arc' && o.args[2] === 1.1);
    expect(wheels).toHaveLength(4); // two half turns each, at the two wheels
    for (const [first, second] of [wheels.slice(0, 2), wheels.slice(2)]) {
      expect(first!.args[0]).toBeCloseTo(second!.args[0]!, 9); // one centre to a wheel
      expect(first!.args[1]).toBeCloseTo(19.3, 6);
      expect(first!.args[3]).toBeCloseTo(Math.PI / 2, 6); // down the left of it…
      expect(first!.args[4]).toBeCloseTo(-Math.PI / 2, 6);
      expect(second!.args[3]).toBeCloseTo(-Math.PI / 2, 6); // …and back up the right
      expect(second!.args[4]).toBeCloseTo(Math.PI / 2, 6);
      expect([first!.args[5], second!.args[5]]).toEqual([true, true]);
    }
  });

  it('a closed shape is closed, so its stroke joins at the start', () => {
    const c = recordingCanvas();
    strokeIcon(c.ctx, MARKER_ICONS.star, 0, 0, 24);
    expect(c.ops.at(-2)!.op).toBe('closePath');
    expect(c.ops.at(-1)!.op).toBe('stroke');
  });
});
