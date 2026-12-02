/** The 3D pinch: fingers apart zoom IN — a shorter camera distance, the same
 *  way round as the wheel and the zoom buttons. (It used to scale the distance
 *  by the finger spread, so spreading fingers pulled the camera back.) */
import { describe, it, expect } from 'vitest';
import { pinchCameraDistance, DIST_MIN, DIST_MAX } from './render3d';

describe('pinchCameraDistance', () => {
  it('fingers apart bring the camera closer, together move it away', () => {
    expect(pinchCameraDistance(40, 100, 200)).toBe(20);
    expect(pinchCameraDistance(40, 100, 50)).toBe(80);
  });

  it('does not move when the fingers have not spread', () => {
    expect(pinchCameraDistance(40, 100, 100)).toBe(40);
  });

  it('stops at the zoom limits', () => {
    expect(pinchCameraDistance(40, 100, 100_000)).toBe(DIST_MIN);
    expect(pinchCameraDistance(40, 100, 0.001)).toBe(DIST_MAX);
    // a floor fitted farther back than the usual ceiling keeps that headroom
    expect(pinchCameraDistance(40, 100, 0.001, 300)).toBe(300);
  });

  it('ignores a degenerate spread instead of jumping the camera', () => {
    expect(pinchCameraDistance(40, 0, 120)).toBe(40);
    expect(pinchCameraDistance(40, 100, 0)).toBe(40);
  });
});
