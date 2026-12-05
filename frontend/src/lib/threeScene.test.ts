/** The WebGL scene's pure half: its camera must agree with the classic
 *  projection to the pixel, and its buffers must carry the faces intact. */
import { describe, it, expect } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { aimCamera, buildLines, buildPhotoMesh, buildMesh, triangulate, GL_NEAR } from './threeScene';
import { project, cameraEye, DEFAULT_FOV, type Camera3D, type V3 } from './camera3d';
import { type Face } from './faces';

const W = 390;
const H = 700;

/** Where three.js puts a MAP-space point (pre-mirror) on the canvas, in px. */
function threePixel(camera: PerspectiveCamera, p: V3): { x: number; y: number } {
  const v = new Vector3(p.x, -p.y, p.z).project(camera);
  return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
}

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: V3, b: V3): V3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const triArea = (a: V3, b: V3, c: V3) => Math.hypot(...Object.values(cross(sub(b, a), sub(c, a)))) / 2;

function polygonArea(pts: V3[]): number {
  // Newell
  let nx = 0;
  let ny = 0;
  let nz = 0;
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  });
  return Math.hypot(nx, ny, nz) / 2;
}

describe('aimCamera', () => {
  const points: V3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 40, y: 0, z: 0 },
    { x: 40, y: 30, z: 0 },
    { x: 0, y: 30, z: 0 },
    { x: 20, y: 15, z: 0 }, // the look-at target
    { x: 12.5, y: 22.25, z: 1.5 }, // a shelf top
    { x: 33, y: 4.5, z: 3.2 }, // a wall top
  ];

  // across the orbit: every quadrant of yaw, eye-level to near straight down,
  // close in to a whole-floor fit
  const cameras: Camera3D[] = [];
  for (const yaw of [0, 0.7, Math.PI, 4.2]) {
    for (const pitch of [0.18, 0.9, 1.45]) {
      for (const dist of [5, 30, 120]) cameras.push({ yaw, pitch, dist, tx: 20, ty: 15, tz: 0 });
    }
  }

  it('lands every point on the pixel the classic projection computes', () => {
    const camera = new PerspectiveCamera();
    for (const cam of cameras) {
      aimCamera(camera, cam, W, H);
      for (const p of points) {
        const classic = project(cam, W, H, p);
        if (!classic) continue; // behind the near plane in this engine's terms; three.js clips it too
        const gl = threePixel(camera, p);
        expect(gl.x, `x at yaw ${cam.yaw} pitch ${cam.pitch} dist ${cam.dist}`).toBeCloseTo(classic.x, 5);
        expect(gl.y, `y at yaw ${cam.yaw} pitch ${cam.pitch} dist ${cam.dist}`).toBeCloseTo(classic.y, 5);
      }
    }
  });

  it('is not a mirrored picture: the eye is where cameraEye says, looking at the target', () => {
    const cam: Camera3D = { yaw: 0.6, pitch: 0.4, dist: 24, tx: 10, ty: 8, tz: 0 };
    const camera = new PerspectiveCamera();
    aimCamera(camera, cam, W, H);
    const eye = cameraEye(cam);
    expect(camera.position.x).toBeCloseTo(eye.x, 10);
    expect(camera.position.y).toBeCloseTo(-eye.y, 10); // mirrored with the scene
    expect(camera.position.z).toBeCloseTo(eye.z, 10);
    // the target sits dead centre…
    const centre = threePixel(camera, { x: cam.tx, y: cam.ty, z: cam.tz });
    expect(centre.x).toBeCloseTo(W / 2, 6);
    expect(centre.y).toBeCloseTo(H / 2, 6);
    // …and at yaw 0 world +x runs to the right and +z up, as on the 2D map
    const right = threePixel(camera, { x: cam.tx + 1, y: cam.ty, z: cam.tz });
    const up = threePixel(camera, { x: cam.tx, y: cam.ty, z: cam.tz + 1 });
    expect(right.x).toBeGreaterThan(centre.x);
    expect(up.y).toBeLessThan(centre.y);
    expect(camera.fov).toBeCloseTo((DEFAULT_FOV * 180) / Math.PI, 10);
    expect(camera.aspect).toBeCloseTo(W / H, 10);
    expect(camera.near).toBe(GL_NEAR);
  });

  it('honours a camera that overrides the field of view', () => {
    const cam: Camera3D = { yaw: 1.1, pitch: 0.7, dist: 40, tx: 20, ty: 15, tz: 0, fov: 0.6 };
    const camera = new PerspectiveCamera();
    aimCamera(camera, cam, W, H);
    const p = { x: 31, y: 9, z: 1.2 };
    const classic = project(cam, W, H, p)!;
    const gl = threePixel(camera, p);
    expect(gl.x).toBeCloseTo(classic.x, 5);
    expect(gl.y).toBeCloseTo(classic.y, 5);
  });
});

describe('triangulate', () => {
  const at = (tri: number[], pts: V3[]) => tri.map((i) => pts[i]!);

  it('covers a triangle and a convex quad exactly', () => {
    const tri: V3[] = [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 0, y: 3, z: 0 }];
    expect(triangulate(tri)).toEqual([[0, 1, 2]]);
    // a shelf's top, turned 30°
    const quad: V3[] = [
      { x: 1, y: 1, z: 1.5 }, { x: 5, y: 3, z: 1.5 }, { x: 4, y: 5, z: 1.5 }, { x: 0, y: 3, z: 1.5 },
    ];
    const tris = triangulate(quad).map((t) => at(t, quad));
    expect(tris).toHaveLength(2);
    expect(tris.reduce((sum, [a, b, c]) => sum + triArea(a, b, c), 0)).toBeCloseTo(polygonArea(quad), 10);
  });

  it('cuts a concave polygon (an L-shaped department) without losing or adding area', () => {
    const l: V3[] = [
      { x: 0, y: 0, z: 0.06 }, { x: 10, y: 0, z: 0.06 }, { x: 10, y: 4, z: 0.06 }, { x: 4, y: 4, z: 0.06 },
      { x: 4, y: 10, z: 0.06 }, { x: 0, y: 10, z: 0.06 },
    ];
    const tris = triangulate(l).map((t) => at(t, l));
    expect(tris.length).toBeGreaterThanOrEqual(4); // a fan from corner 0 would miss the notch
    expect(tris.reduce((sum, [a, b, c]) => sum + triArea(a, b, c), 0)).toBeCloseTo(polygonArea(l), 10);
    // no triangle wanders outside the L
    for (const [a, b, c] of tris) {
      const cx = (a.x + b.x + c.x) / 3;
      const cy = (a.y + b.y + c.y) / 3;
      const inside = (cx <= 4 && cy <= 10) || (cx <= 10 && cy <= 4);
      expect(inside).toBe(true);
    }
  });

  it('returns nothing for a polygon with no area', () => {
    const line: V3[] = [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 2, y: 2, z: 2 }, { x: 3, y: 3, z: 3 }];
    expect(triangulate(line)).toEqual([]);
    expect(triangulate(line.slice(0, 2))).toEqual([]);
  });
});

describe('buffers', () => {
  it('buildMesh mirrors y, colours each vertex in its face, and indexes one triangle per corner pair', () => {
    const faces: Face[] = [
      { pts: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }], fill: '#ff0000' },
      { pts: [{ x: 5, y: 5, z: 0 }, { x: 6, y: 5, z: 0 }, { x: 6, y: 5, z: 2 }], fill: '#808080' },
    ];
    const mesh = buildMesh(faces);
    expect(mesh.positions).toHaveLength(7 * 3);
    // (x, -y, z): the floor corner (0, 4) is stored at y = -4
    [0, 0, 0].forEach((want, i) => expect(mesh.positions[i]).toBeCloseTo(want, 6));
    expect(mesh.positions[7]).toBe(-4);
    // sRGB 0x80 is 0.5 to the eye, ≈0.216 in linear — what the shader will convert back
    const grey = mesh.colors.slice(4 * 3);
    expect(grey[0]).toBeCloseTo(0.2158, 3);
    expect(mesh.colors[0]).toBe(1); // the red face stays red
    expect(mesh.colors[1]).toBe(0);
    expect([...mesh.index]).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6]);
  });

  it('skips faces that have no area', () => {
    const flat: Face[] = [{ pts: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, { x: 2, y: 2, z: 2 }], fill: '#ffffff' }];
    expect(buildMesh(flat).index).toHaveLength(0);
  });

  it('buildLines lifts the grid off the floor slab and groups it by colour', () => {
    const lines: Face[] = [
      { pts: [{ x: 1, y: 0, z: 0 }, { x: 1, y: 30, z: 0 }], stroke: '#dfe3d8', line: true },
      { pts: [{ x: 2, y: 0, z: 0 }, { x: 2, y: 30, z: 0 }], stroke: '#dfe3d8', line: true },
      { pts: [{ x: 0, y: 1, z: 0 }, { x: 40, y: 1, z: 0 }], stroke: '#abcdef', line: true },
      { pts: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }], fill: '#ffffff' }, // not a line
    ];
    const groups = buildLines(lines);
    expect(groups).toHaveLength(2);
    const grid = groups.find((g) => g.stroke === '#dfe3d8')!;
    // every endpoint: x, -y, and the 5 mm lift (float32, so compared loosely)
    const want = [1, 0, 0.005, 1, -30, 0.005, 2, 0, 0.005, 2, -30, 0.005];
    expect(grid.positions).toHaveLength(want.length);
    grid.positions.forEach((got, i) => expect(got).toBeCloseTo(want[i]!, 6));
  });

  it('buildPhotoMesh lays each image across its facing, the right way up', () => {
    const facing = (x: number): Face => ({
      pts: [
        { x: x + 0.1, y: 2, z: 1.2 }, { x: x - 0.1, y: 2, z: 1.2 }, { x: x - 0.1, y: 2, z: 0.9 }, { x: x + 0.1, y: 2, z: 0.9 },
      ],
      fill: '#2f6f3e',
      photo: '/media/a.jpg',
    });
    const { uvs, positions } = buildPhotoMesh([facing(3), facing(5)]);
    expect(positions).toHaveLength(8 * 3);
    // top-left, top-right, bottom-right, bottom-left of a flipped texture
    expect([...uvs]).toEqual([0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0]);
  });
});
