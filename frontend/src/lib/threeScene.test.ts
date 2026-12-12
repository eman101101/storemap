/** The WebGL scene's pure half: its camera must agree with the overlay's
 *  projection to the pixel, its buffers must carry the faces intact, and the
 *  photo pages must keep every photo where a facing's corners were written. */
import { describe, it, expect } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  aimCamera, buildLines, buildMesh, mergeMeshes, chunkSizeFor, triangulate,
  TilePlanner, DENSE_PHOTOS, SPARSE_PHOTOS, PAGE_PX, type MeshData, type TileRect,
  GL_NEAR,
} from './threeScene';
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

  it('lands every point on the pixel the overlay’s projection computes', () => {
    const camera = new PerspectiveCamera();
    for (const cam of cameras) {
      aimCamera(camera, cam, W, H);
      for (const p of points) {
        const overlay = project(cam, W, H, p);
        if (!overlay) continue; // behind the near plane; three.js clips it too
        const gl = threePixel(camera, p);
        expect(gl.x, `x at yaw ${cam.yaw} pitch ${cam.pitch} dist ${cam.dist}`).toBeCloseTo(overlay.x, 5);
        expect(gl.y, `y at yaw ${cam.yaw} pitch ${cam.pitch} dist ${cam.dist}`).toBeCloseTo(overlay.y, 5);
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
    const overlay = project(cam, W, H, p)!;
    const gl = threePixel(camera, p);
    expect(gl.x).toBeCloseTo(overlay.x, 5);
    expect(gl.y).toBeCloseTo(overlay.y, 5);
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
  const quad = (x: number, fill: string): Face => ({
    pts: [{ x, y: 0, z: 0 }, { x: x + 1, y: 0, z: 0 }, { x: x + 1, y: 1, z: 0 }, { x, y: 1, z: 0 }],
    fill,
  });

  it('buildMesh mirrors y, colours each vertex in its face, and indexes one triangle per corner pair', () => {
    const faces: Face[] = [
      { pts: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 2, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }], fill: '#ff0000' },
      { pts: [{ x: 5, y: 5, z: 0 }, { x: 6, y: 5, z: 0 }, { x: 6, y: 5, z: 2 }], fill: '#808080' },
    ];
    const mesh = buildMesh(faces)!;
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
    expect(buildMesh(flat)).toBeNull();
    const line: Face[] = [
      quad(0, '#ffffff'),
      { pts: [{ x: 9, y: 0, z: 0 }, { x: 9, y: 1, z: 0 }], stroke: '#cccccc', line: true }, // a line: not a polygon
      { pts: [{ x: 0, y: 0, z: 1 }, { x: 1, y: 1, z: 1 }, { x: 2, y: 2, z: 1 }, { x: 3, y: 3, z: 1 }], fill: '#ffffff' },
    ];
    expect([...buildMesh(line)!.index]).toEqual([0, 1, 2, 0, 2, 3]);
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

  it('lays a photo across its facing from its square on a page, the right way up', () => {
    const facing = (x: number): Face => ({
      pts: [
        { x: x + 0.1, y: 2, z: 1.2 }, { x: x - 0.1, y: 2, z: 1.2 }, { x: x - 0.1, y: 2, z: 0.9 }, { x: x + 0.1, y: 2, z: 0.9 },
      ],
      fill: '#2f6f3e',
      photo: '/media/a.jpg',
    });
    const square: TileRect = { page: 0, u0: 0.1, v0: 0.2, u1: 0.3, v1: 0.4 };
    const { uvs, positions, colors } = buildMesh([facing(3), facing(5)], () => square)!;
    expect(positions).toHaveLength(8 * 3);
    // top-left, top-right, bottom-right, bottom-left of the facing, each on
    // its own corner of the square (float32, so compared loosely)
    const want = [0.1, 0.4, 0.3, 0.4, 0.3, 0.2, 0.1, 0.2, 0.1, 0.4, 0.3, 0.4, 0.3, 0.2, 0.1, 0.2];
    expect(uvs).toHaveLength(want.length);
    [...uvs!].forEach((got, i) => expect(got).toBeCloseTo(want[i]!, 6));
    // the photo's own colours come through: its facing is white, not its fill
    expect([...colors].every((c) => c === 1)).toBe(true);
    expect(buildMesh([facing(3)])!.uvs).toBeUndefined(); // no page to read: no texture coordinates at all
  });

  it('keeps a facing without a photo in its own colour among textured ones, reading the empty corner of the page', () => {
    const plain: Face = { pts: [{ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 1 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }], fill: '#808080' };
    const photo: Face = { ...plain, pts: plain.pts.map((p) => ({ ...p, x: p.x + 2 })), photo: '/media/a.jpg' };
    const { uvs, colors } = buildMesh([plain, photo], () => ({ page: 0, u0: 0.5, v0: 0.5, u1: 0.6, v1: 0.6 }))!;
    // the first four vertices read (0, 0) — the square every page keeps empty — and keep their grey
    expect([...uvs!].slice(0, 8).every((u) => u === 0)).toBe(true);
    expect(colors[0]).toBeCloseTo(0.2158, 3);
    expect(colors[12]).toBe(1); // the photo's facing, white under the photo
  });

  it('merges meshes end to end, moving their indices up to match', () => {
    const a = buildMesh([{ pts: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }], fill: '#ff0000' }])!;
    const b = buildMesh([quad(4, '#00ff00')])!;
    const merged = mergeMeshes([a, b])!;
    expect(merged.positions).toHaveLength(7 * 3);
    expect(merged.positions[9]).toBe(4); // the second mesh's first vertex, after the first's three
    expect([...merged.index]).toEqual([0, 1, 2, 3, 4, 5, 3, 5, 6]);
    expect(merged.index).toBeInstanceOf(Uint16Array);
    expect(mergeMeshes([a])).toBe(a); // one part is that part
    expect(mergeMeshes([])).toBeNull();
  });

  it('counts indices past 65,535 vertices in the wider type', () => {
    // four vertices a face: 16,384 faces make 65,536 vertices, one too many for 16 bits
    const many: Face[] = Array.from({ length: 16_384 }, (_, i) => quad(i, '#cccccc'));
    expect(buildMesh(many)!.index).toBeInstanceOf(Uint32Array);
    expect(buildMesh(many.slice(1))!.index).toBeInstanceOf(Uint16Array);
    const parts: MeshData[] = [];
    for (let i = 0; i < 256; i++) parts.push(buildMesh(many.slice(i * 64, i * 64 + 64))!);
    const merged = mergeMeshes(parts)!;
    expect(merged.index).toBeInstanceOf(Uint32Array);
    expect(merged.index.at(-1)).toBe(256 * 256 - 1);
  });
});

describe('chunkSizeFor', () => {
  it('is never less than a dozen metres, and never cuts the floor into more than a 4 × 4 grid', () => {
    expect(chunkSizeFor(30, 20)).toBe(12);
    expect(chunkSizeFor(84, 54)).toBe(21);
    expect(chunkSizeFor(100, 12)).toBe(25);
    expect(chunkSizeFor(48, 96)).toBe(24);
  });
});

describe('TilePlanner', () => {
  const urls = (n: number) => new Set(Array.from({ length: n }, (_, i) => `/p${i}.jpg`));
  const slotsOf = (planner: TilePlanner, us: string[]) => us.map((u) => planner.slot(u));

  it('gives every photo a square, and keeps it there while the photo is shown', () => {
    const planner = new TilePlanner();
    expect(planner.claim(urls(3))).toEqual(new Set()); // nothing was on any square before
    expect(planner.squaresPerRow()).toBe(8); // 256 px squares: a facing is never magnified past them
    const before = slotsOf(planner, ['/p0.jpg', '/p1.jpg', '/p2.jpg']);
    planner.claim(urls(3));
    expect(slotsOf(planner, ['/p0.jpg', '/p1.jpg', '/p2.jpg'])).toEqual(before);
    expect(planner.pages()).toBe(1);
    expect(planner.slot('/gone.jpg')).toBeUndefined();
  });

  it('keeps the first square of every page empty: it is what a facing with no photo reads', () => {
    const planner = new TilePlanner();
    planner.claim(urls(130)); // three pages of 63
    expect(planner.pages()).toBe(3);
    let squares = 0;
    for (const url of planner.urls()) {
      const { index } = planner.slot(url)!;
      expect(index % (8 * 8)).not.toBe(0); // square 0 of a page is never handed out…
      squares++;
    }
    expect(squares).toBe(130);
  });

  it('hands a square whose photo has gone to the next one, and says which photo took it', () => {
    const planner = new TilePlanner();
    planner.claim(urls(5));
    const vacated = planner.slot('/p2.jpg');
    expect(planner.claim(new Set(['/p0.jpg', '/p1.jpg', '/p3.jpg', '/p4.jpg', '/p5.jpg']))).toEqual(new Set(['/p5.jpg']));
    expect(planner.slot('/p5.jpg')).toEqual(vacated);
    // a square is only reused: a photo that stayed keeps its own
    expect(planner.claim(new Set(['/p0.jpg', '/p1.jpg', '/p3.jpg', '/p4.jpg', '/p5.jpg']))).toEqual(new Set());
  });

  it('gives a store that shows many photos the smaller squares, and lays its pages out anew', () => {
    const planner = new TilePlanner();
    planner.claim(urls(DENSE_PHOTOS));
    expect(planner.squaresPerRow()).toBe(8);
    const layout = planner.layoutId();
    expect(planner.claim(urls(DENSE_PHOTOS + 1))).toEqual(new Set()); // every photo is on a new square…
    expect(planner.squaresPerRow()).toBe(16);
    expect(planner.layoutId()).toBe(layout + 1);
    expect(planner.slot('/p0.jpg')).toEqual({ page: 0, index: 1 }); // …counted from the first
    expect(planner.pages()).toBe(1); // 255 squares to a page
    // and keeps the small squares until the store shows far fewer photos
    planner.claim(urls(SPARSE_PHOTOS + 1));
    expect(planner.squaresPerRow()).toBe(16);
    planner.claim(urls(SPARSE_PHOTOS - 1));
    expect(planner.squaresPerRow()).toBe(8);
  });

  it('remembers which photos are on their page', () => {
    const planner = new TilePlanner();
    planner.claim(urls(2));
    expect(planner.isPainted('/p0.jpg')).toBe(false);
    planner.markPainted('/p0.jpg');
    expect(planner.isPainted('/p0.jpg')).toBe(true);
    // a photo that stayed is still on its page; one that left and came back is not
    planner.claim(urls(1));
    planner.claim(urls(2));
    expect(planner.isPainted('/p0.jpg')).toBe(true);
    expect(planner.isPainted('/p1.jpg')).toBe(false);
  });

  it('fits the squares it promises on a page', () => {
    expect(PAGE_PX / 8).toBe(256);
    expect(PAGE_PX / 16).toBe(128);
  });
});
