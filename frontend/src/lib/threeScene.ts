/**
 * The 3D map's raster on WebGL, through three.js — the alternative to the
 * classic Canvas2D painter in render3d.ts.
 *
 * It draws exactly what the classic engine draws. The same flat-shaded faces
 * (buildSceneFaces, stockFaces, routeFaces) already carry their shaded
 * colours, so nothing here lights or sorts: one merged mesh per draw layer,
 * and the depth buffer where the classic engine walks a BSP. Labels, markers
 * and hit positions are the screen-space overlay both engines share
 * (drawOverlay), which the caller paints on a transparent canvas above this
 * one — so a tap means the same thing in either.
 *
 * Coordinates: the map's world is x right, y DOWN (as the 2D map is drawn),
 * z up — a left-handed frame, and WebGL's is not. Every point is mirrored
 * here to (x, -y, z). Mirroring the scene and the camera together leaves the
 * picture untouched, so aimCamera() puts the three.js camera on the very
 * pixels project() computes (threeScene.test.ts holds it to that).
 *
 * Loaded on demand (Map3D imports it when a 3D view opens with WebGL chosen):
 * visitors who never open a 3D map never download three.js.
 */
import * as THREE from 'three';
import { cameraEye, DEFAULT_FOV, type Camera3D, type V3 } from './camera3d';
import { type Face } from './faces';

/**
 * Near plane of the WebGL camera (m). The classic engine clips at 0.25 m; a
 * depth buffer spends its precision on the near plane, and the scene leans on
 * millimetres (shelf strips stand 3 mm proud of the face they sit on), so the
 * WebGL camera starts a little farther out. The eye is never nearer than 3 m
 * to what it orbits.
 */
export const GL_NEAR = 0.5;
const GL_FAR = 1200;
/** The 1 m grid is drawn on the floor slab: lifted this far (m) so the two never fight for the same depth. */
const LINE_LIFT_M = 0.005;
/** The route is drawn over the shelves it passes, at this opacity — as the classic engine's overlay pass does. */
const ROUTE_ALPHA = 0.9;

/** Whether this device can give a WebGL2 context at all (three.js needs WebGL2). */
export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext(); // release the probe's context
    return true;
  } catch {
    return false;
  }
}

/**
 * Aim a three.js camera at what a Camera3D looks at. After this, a world point
 * lands on the same screen pixel as render3d's project() gives it: same eye,
 * same vertical field of view, same up direction.
 */
export function aimCamera(camera: THREE.PerspectiveCamera, cam: Camera3D, w: number, h: number): void {
  const eye = cameraEye(cam);
  camera.fov = ((cam.fov ?? DEFAULT_FOV) * 180) / Math.PI;
  camera.aspect = w / h;
  camera.near = GL_NEAR;
  camera.far = GL_FAR;
  camera.position.set(eye.x, -eye.y, eye.z);
  camera.up.set(0, 0, 1);
  camera.lookAt(cam.tx, -cam.ty, cam.tz);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

export interface MeshData {
  /** xyz per vertex, already mirrored to (x, -y, z) */
  positions: Float32Array;
  /** linear rgb per vertex — three.js converts to sRGB on output */
  colors: Float32Array;
  index: Uint32Array;
}

const comp = (p: V3, axis: number) => (axis === 0 ? p.x : axis === 1 ? p.y : p.z);

const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const dot = (a: V3, b: V3) => a.x * b.x + a.y * b.y + a.z * b.z;
const mag = (a: V3) => Math.hypot(a.x, a.y, a.z);

/** Triangles of a flat polygon, as index triples into its points (none when it has no area). */
export function triangulate(pts: V3[]): number[][] {
  const n = pts.length;
  if (n < 3) return [];
  // Newell's normal: which axis the polygon lies across decides its 2D plane
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ax + ay + az < 1e-12) return []; // all in a line: nothing to fill
  if (n === 3) return [[0, 1, 2]];
  if (n === 4) {
    // every quad the engine builds is convex, which two triangles in a fan
    // cover exactly — but a hand-drawn four-corner polygon need not be
    const edges = [0, 1, 2, 3].map((i) => sub(pts[(i + 1) % 4]!, pts[i]!));
    const turns = edges.map((e, i) => cross(e, edges[(i + 1) % 4]!));
    const reference = turns.find((t) => mag(t) > 1e-12);
    if (reference && turns.every((t) => dot(t, reference) > 0)) return [[0, 1, 2], [0, 2, 3]];
  }
  // anything else (a department's outline can be concave): ear-clipping in the polygon's own plane
  const drop = ax > ay && ax > az ? 0 : ay > az ? 1 : 2;
  const axes = [0, 1, 2].filter((a) => a !== drop);
  try {
    const contour = pts.map((p) => new THREE.Vector2(comp(p, axes[0]!), comp(p, axes[1]!)));
    return THREE.ShapeUtils.triangulateShape(contour, []);
  } catch {
    return [];
  }
}

const colorOf = new THREE.Color();

/** One merged mesh from a list of polygon faces: every vertex in its face's (linear) colour. */
export function buildMesh(faces: Face[]): MeshData {
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  for (const face of faces) {
    const tris = triangulate(face.pts);
    if (!tris.length) continue;
    // ColorManagement is on: a css colour is read as sRGB and kept linear
    colorOf.setStyle(face.fill ?? '#000000', THREE.SRGBColorSpace);
    const base = positions.length / 3;
    for (const p of face.pts) {
      positions.push(p.x, -p.y, p.z);
      colors.push(colorOf.r, colorOf.g, colorOf.b);
    }
    for (const [a, b, c] of tris) index.push(base + a, base + b, base + c);
  }
  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    index: new Uint32Array(index),
  };
}

/** Photo facings: their quads as mesh data, plus the texture coordinates that put each image on its quad. */
export function buildPhotoMesh(faces: Face[]): MeshData & { uvs: Float32Array } {
  const quads = faces.filter((f) => f.pts.length === 4);
  const data = buildMesh(quads);
  // a facing's points run top-left, top-right, bottom-right, bottom-left; a
  // flipped texture (the default for images) has v = 1 at the image's top
  const onQuad = [0, 1, 1, 1, 1, 0, 0, 0];
  const uvs = new Float32Array(quads.length * 8);
  for (let i = 0; i < quads.length; i++) uvs.set(onQuad, i * 8);
  return { ...data, uvs };
}

/** Line faces (the grid) as endpoint pairs in (x, -y, z + lift), one buffer per stroke colour. */
export function buildLines(faces: Face[]): { positions: Float32Array; stroke: string }[] {
  const byStroke = new Map<string, number[]>();
  for (const f of faces) {
    if (!f.line || f.pts.length < 2) continue;
    const stroke = f.stroke ?? '#cccccc';
    const out = byStroke.get(stroke) ?? [];
    for (const p of f.pts) out.push(p.x, -p.y, p.z + LINE_LIFT_M);
    byStroke.set(stroke, out);
  }
  return [...byStroke].map(([stroke, positions]) => ({ positions: new Float32Array(positions), stroke }));
}

function disposeObject(obj: THREE.Object3D): void {
  const meshed = obj as THREE.Mesh;
  meshed.geometry?.dispose();
  (meshed.material as THREE.Material | undefined)?.dispose();
}

/**
 * The WebGL view of one floor: three draw layers (the fixtures, the stocking
 * on their faces, the route) under one camera. A layer's geometry is replaced
 * wholesale when the data behind it changes — orbiting only moves the camera.
 */
export class GlScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, GL_NEAR, GL_FAR);
  private fixtures = new THREE.Group();
  private stock = new THREE.Group();
  private route = new THREE.Group();
  private textures = new Map<string, THREE.Texture>();
  private sized = { w: 0, h: 0, dpr: 0 };

  /** Throws when no WebGL2 context can be had — the caller keeps the classic engine then. */
  constructor(
    canvas: HTMLCanvasElement,
    /** The device took the context away (tab restored after a long sleep, GPU reset). */
    onContextLost?: () => void
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0); // see-through: the page's sky gradient shows behind
    this.scene.add(this.fixtures, this.stock, this.route);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); // acknowledge the loss, so a restore is possible at all
      onContextLost?.();
    });
  }

  /** Swap in new faces. A layer left out keeps what it has. */
  setGeometry(faces: { fixtures?: Face[]; stock?: Face[]; route?: Face[] }, images: Map<string, HTMLImageElement>): void {
    if (faces.fixtures) this.replace(this.fixtures, faces.fixtures, images);
    if (faces.stock) this.replace(this.stock, faces.stock, images);
    if (faces.route) this.replace(this.route, faces.route, images, true);
  }

  private replace(group: THREE.Group, faces: Face[], images: Map<string, HTMLImageElement>, onTop = false): void {
    const opaque: Face[] = [];
    const byAlpha = new Map<number, Face[]>();
    const byPhoto = new Map<string, Face[]>();
    for (const f of faces) {
      if (f.line) continue; // the grid, handled below as line segments
      // a facing whose photo is loaded shows the photo; until then, its colour
      if (f.photo && images.get(f.photo)?.naturalWidth) byPhoto.set(f.photo, [...(byPhoto.get(f.photo) ?? []), f]);
      else if ((f.alpha ?? 1) < 1 || onTop) {
        // drawn over the shelves, the route is also a little see-through — as in the classic overlay pass
        const alpha = onTop ? Math.min(f.alpha ?? 1, ROUTE_ALPHA) : f.alpha!;
        byAlpha.set(alpha, [...(byAlpha.get(alpha) ?? []), f]);
      } else opaque.push(f);
    }
    for (const child of [...group.children]) disposeObject(child);
    group.clear();

    const add = (obj: THREE.Mesh | THREE.LineSegments, material: THREE.Material) => {
      if (onTop) {
        material.depthTest = false;
        obj.renderOrder = 20; // after every other transparent thing
      }
      group.add(obj);
    };
    const mesh = (data: MeshData, material: THREE.Material, uvs?: Float32Array) => {
      if (!data.index.length) return;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      if (uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
      add(new THREE.Mesh(geometry, material), material);
    };

    if (opaque.length) mesh(buildMesh(opaque), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    for (const { positions, stroke } of buildLines(faces)) {
      const material = new THREE.LineBasicMaterial({ color: new THREE.Color(stroke) });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      add(new THREE.LineSegments(geometry, material), material);
    }
    // see-through markings (zones, aisle ribbons) after the solids, never writing depth — they lie on the floor
    for (const [alpha, list] of byAlpha) {
      mesh(buildMesh(list), new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: alpha, depthWrite: false,
      }));
    }
    for (const [url, list] of byPhoto) {
      const data = buildPhotoMesh(list);
      mesh(data, new THREE.MeshBasicMaterial({ map: this.texture(url, images.get(url)!), side: THREE.DoubleSide }), data.uvs);
    }
  }

  private texture(url: string, img: HTMLImageElement): THREE.Texture {
    let tex = this.textures.get(url);
    if (!tex) {
      tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      // shelf facings are read at a grazing angle; a little anisotropy keeps them legible
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      tex.needsUpdate = true;
      this.textures.set(url, tex);
    }
    return tex;
  }

  render(cam: Camera3D, w: number, h: number, dpr: number): void {
    if (w < 1 || h < 1) return;
    if (this.sized.w !== w || this.sized.h !== h || this.sized.dpr !== dpr) {
      this.sized = { w, h, dpr };
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false); // the canvas's CSS size is the page's business
    }
    aimCamera(this.camera, cam, w, h);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const layer of [this.fixtures, this.stock, this.route]) {
      for (const child of [...layer.children]) disposeObject(child);
    }
    for (const tex of this.textures.values()) tex.dispose();
    this.textures.clear();
    this.renderer.dispose();
    this.renderer.forceContextLoss(); // browsers allow only a handful of live contexts
  }
}
