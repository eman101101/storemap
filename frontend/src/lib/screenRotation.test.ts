import { describe, it, expect } from 'vitest';
import { toLocalPoint, toLocalRect, toLocalViewport } from './screenRotation';

describe('screenRotation math', () => {
  // phone portrait: 390 wide × 844 tall, rotated 90° clockwise → 844 × 390 local
  const W = 390;
  const H = 844;

  it('passes through unchanged when upright', () => {
    expect(toLocalPoint(120, 340, false, W)).toEqual({ x: 120, y: 340 });
    expect(toLocalViewport(W, H, false)).toEqual({ width: W, height: H });
    expect(toLocalRect({ left: 10, top: 20, right: 110, bottom: 70, width: 100, height: 50 }, false, W)).toEqual({
      left: 10, top: 20, right: 110, bottom: 70, width: 100, height: 50,
    });
  });

  it('maps the four screen corners to the four rotated app corners', () => {
    // forward transform: (cx, cy) = (W - ly, lx)
    expect(toLocalPoint(W, 0, true, W)).toEqual({ x: 0, y: 0 }); // screen top-right → local top-left
    expect(toLocalPoint(W, H, true, W)).toEqual({ x: H, y: 0 }); // screen bottom-right → local top-right
    expect(toLocalPoint(0, 0, true, W)).toEqual({ x: 0, y: W }); // screen top-left → local bottom-left
    expect(toLocalPoint(0, H, true, W)).toEqual({ x: H, y: W }); // screen bottom-left → local bottom-right
  });

  it('inverts a rotated element DOMRect back to local box coordinates and relative taps match', () => {
    // Suppose a canvas sits at local (L=100, T=50) with size (w=600, h=300).
    // Forward transform maps its corners to screen x in [W - 350, W - 50] and y in [100, 700].
    const screenRect = {
      left: W - 350,
      right: W - 50,
      top: 100,
      bottom: 700,
      width: 300,
      height: 600,
    };
    const local = toLocalRect(screenRect, true, W);
    expect(local).toEqual({ left: 100, top: 50, right: 700, bottom: 350, width: 600, height: 300 });

    // Tap at local offset (20, 30) inside the canvas → local (120, 80) → screen (W - 80, 120)
    const tap = toLocalPoint(W - 80, 120, true, W);
    expect({ x: tap.x - local.left, y: tap.y - local.top }).toEqual({ x: 20, y: 30 });
  });

  it('swaps viewport width and height when rotated', () => {
    expect(toLocalViewport(W, H, true)).toEqual({ width: H, height: W });
  });

  it('preserves drag deltas in the rotated direction', () => {
    // Dragging finger down the phone (+50 screen Y) moves +50 in local X (right)
    const a = toLocalPoint(200, 100, true, W);
    const b = toLocalPoint(200, 150, true, W);
    expect({ dx: b.x - a.x, dy: b.y - a.y }).toEqual({ dx: 50, dy: 0 });
    // Dragging finger left across the phone (-40 screen X) moves +40 in local Y (down)
    const c = toLocalPoint(160, 100, true, W);
    expect({ dx: c.x - a.x, dy: c.y - a.y }).toEqual({ dx: 0, dy: 40 });
  });
});
