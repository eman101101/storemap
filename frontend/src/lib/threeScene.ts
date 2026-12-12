/**
 * The 3D map's raster on WebGL, through three.js — the map's one raster.
 *
 * It draws the map's flat-shaded faces (sceneBuild.ts, faces.ts) as merged
 * meshes. The faces already carry their shaded colours, so nothing here lights
 * or sorts: the depth buffer settles what lies in front of what. Labels,
 * markers and hit positions are the screen-space overlay (drawOverlay), which
 * the caller paints on a transparent canvas above this one.
 *
 * What a frame costs is kept to what changed:
 *   - the floor, the fixtures, the stocking and the route are each a layer, and
 *     only the layer whose data changed is built again;
 *   - a fixture's faces are built once per change to that fixture, not to the
 *     floor — dragging one shelf across a big store uploads that shelf alone;
 *   - the product photos share texture pages (PhotoAtlas), so a store with a
 *     thousand photos is a handful of textures and draw calls, not a thousand
 *     of each;
 *   - the fixtures and the stocking are cut into chunks of floor, and the GPU
 *     is asked for no chunk that is off-screen.
 *
 * Coordinates: the map's world is x right, y DOWN (as the 2D map is drawn),
 * z up — a left-handed frame, and WebGL's is not. Every point is mirrored
 * here to (x, -y, z). Mirroring the scene and the camera together leaves the
 * picture untouched, so aimCamera() puts the three.js camera on the very
 * pixels project() computes (threeScene.test.ts holds it to that).
 *
 * Loaded on demand (Map3D imports it when a 3D view opens): visitors who
 * never open a 3D map never download three.js.
 */
import * as THREE from 'three';
import { cameraEye, DEFAULT_FOV, type Camera3D, type V3 } from './camera3d';
import { type Face } from './faces';

/**
 * Near plane of the WebGL camera (m). A depth buffer spends its precision on
 * the near plane, and the scene leans on millimetres (shelf strips stand 3 mm
 * proud of the face they sit on), so the camera starts a little farther out
 * than the eye ever comes: never nearer than 3 m to what it orbits.
 */
export const GL_NEAR = 0.5;
const GL_FAR = 1200;
/** The 1 m grid is drawn on the floor slab: lifted this far (m) so the two never fight for the same depth. */
const LINE_LIFT_M = 0.005;
/** The route is drawn over the shelves it passes, at this opacity. */
const ROUTE_ALPHA = 0.9;
/**
 * Both sides of a face are drawn. The map's faces are not all wound the same
 * way round (a shelf's cap runs opposite to its walls, a stocking facing the
 * other way again), and they are cheap to fill: sorting out their winding to
 * cull the backs would buy little.
 */
const FACE_SIDE = THREE.DoubleSide;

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
 * lands on the same screen pixel as camera3d's project() gives it: same eye,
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
  index: Uint16Array | Uint32Array;
  /** u, v per vertex, where a texture is mapped on. A vertex that reads no texture sits at (0, 0): the empty square every page keeps in its corner. */
  uvs?: Float32Array;
}

/** Where a product's photo sits on its texture page, as the facing's corners will read it. */
export interface TileRect {
  page: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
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

const QUAD: number[][] = [[0, 1, 2], [0, 2, 3]];
const NONE: number[][] = [];

/** Whether a four-corner polygon takes every turn the same way round (a straight corner is not a turn). False when it has no area at all. */
function isConvexQuad(p: V3[]): boolean {
  let rx = 0;
  let ry = 0;
  let rz = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i]!;
    const b = p[(i + 1) & 3]!;
    const c = p[(i + 2) & 3]!;
    const e1x = b.x - a.x;
    const e1y = b.y - a.y;
    const e1z = b.z - a.z;
    const e2x = c.x - b.x;
    const e2y = c.y - b.y;
    const e2z = c.z - b.z;
    const tx = e1y * e2z - e1z * e2y;
    const ty = e1z * e2x - e1x * e2z;
    const tz = e1x * e2y - e1y * e2x;
    if (tx * tx + ty * ty + tz * tz < 1e-24) continue;
    if (rx === 0 && ry === 0 && rz === 0) {
      rx = tx;
      ry = ty;
      rz = tz;
    } else if (tx * rx + ty * ry + tz * rz <= 0) return false;
  }
  return rx !== 0 || ry !== 0 || rz !== 0;
}

/** A convex four-corner face is two triangles in a fan, as every quad the map builds is; anything else goes the long way round. */
function faceTriangles(pts: V3[]): number[][] {
  const n = pts.length;
  if (n < 3) return NONE;
  if (n === 3) return triangulate(pts); // which also knows a triangle with no area
  return n === 4 && isConvexQuad(pts) ? QUAD : triangulate(pts);
}

const colorCache = new Map<string, [number, number, number]>();
const colorOf = new THREE.Color();

/** A css colour as linear rgb, read once per string: a store's faces share a few hundred colours between thousands of faces. */
function linear(color: string): [number, number, number] {
  let rgb = colorCache.get(color);
  if (!rgb) {
    // ColorManagement is on: a css colour is read as sRGB and kept linear
    colorOf.setStyle(color, THREE.SRGBColorSpace);
    rgb = [colorOf.r, colorOf.g, colorOf.b];
    if (colorCache.size < 4096) colorCache.set(color, rgb);
  }
  return rgb;
}

const WHITE: [number, number, number] = [1, 1, 1];
const NO_TILE = (): null => null;

/**
 * One merged mesh from a list of polygon faces, every vertex in its face's
 * (linear) colour. A face with a photo reads it from its square on a page,
 * where the page has it — in white, so the photo's own colours come through.
 */
export function buildMesh(faces: Face[], tileOf: (face: Face) => TileRect | null = NO_TILE): MeshData | null {
  let vertices = 0;
  let indices = 0;
  let textured = false;
  const tris: (number[][] | null)[] = new Array(faces.length);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]!;
    const t = f.line ? NONE : faceTriangles(f.pts);
    tris[i] = t.length ? t : null;
    if (!t.length) continue;
    vertices += f.pts.length;
    indices += t.length * 3;
    if (f.photo && f.pts.length === 4 && tileOf(f)) textured = true;
  }
  if (!vertices) return null;
  const positions = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 3);
  const index = vertices < 65536 ? new Uint16Array(indices) : new Uint32Array(indices);
  const uvs = textured ? new Float32Array(vertices * 2) : undefined;
  // a facing's points run top-left, top-right, bottom-right, bottom-left
  const U = [0, 1, 1, 0];
  const V = [1, 1, 0, 0];
  let v = 0;
  let k = 0;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]!;
    const t = tris[i]!;
    if (!t) continue;
    const tile = uvs && f.photo && f.pts.length === 4 ? tileOf(f) : null;
    const rgb = tile ? WHITE : linear(f.fill ?? '#000000');
    for (let j = 0; j < f.pts.length; j++) {
      const p = f.pts[j]!;
      const o = v * 3;
      positions[o] = p.x;
      positions[o + 1] = -p.y;
      positions[o + 2] = p.z;
      colors[o] = rgb[0];
      colors[o + 1] = rgb[1];
      colors[o + 2] = rgb[2];
      if (uvs && tile) {
        const q = v * 2;
        uvs[q] = U[j] ? tile.u1 : tile.u0;
        uvs[q + 1] = V[j] ? tile.v1 : tile.v0;
      }
      v++;
    }
    const base = v - f.pts.length;
    for (let j = 0; j < t.length; j++) {
      const tri = t[j]!;
      index[k++] = base + tri[0]!;
      index[k++] = base + tri[1]!;
      index[k++] = base + tri[2]!;
    }
  }
  return { positions, colors, index, uvs };
}

/** Several meshes as one: their vertices one after another, their indices moved up to match. */
export function mergeMeshes(parts: MeshData[]): MeshData | null {
  if (parts.length <= 1) return parts[0] ?? null; // one part is that part
  let vertices = 0;
  let indices = 0;
  let textured = false;
  for (const p of parts) {
    vertices += p.positions.length / 3;
    indices += p.index.length;
    if (p.uvs) textured = true;
  }
  if (!vertices) return null;
  const positions = new Float32Array(vertices * 3);
  const colors = new Float32Array(vertices * 3);
  const index = vertices < 65536 ? new Uint16Array(indices) : new Uint32Array(indices);
  const uvs = textured ? new Float32Array(vertices * 2) : undefined;
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    positions.set(p.positions, vo * 3);
    colors.set(p.colors, vo * 3);
    if (uvs && p.uvs) uvs.set(p.uvs, vo * 2);
    for (let i = 0; i < p.index.length; i++) index[io + i] = p.index[i]! + vo;
    vo += p.positions.length / 3;
    io += p.index.length;
  }
  return { positions, colors, index, uvs };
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

const MIN_CHUNK_M = 12;
const MAX_CHUNKS_ACROSS = 4;

/** How much floor a chunk spans: never less than a dozen metres, and never so little that the floor is cut into more than a 4 × 4 grid. */
export function chunkSizeFor(widthM: number, heightM: number): number {
  return Math.max(MIN_CHUNK_M, Math.ceil(Math.max(widthM, heightM) / MAX_CHUNKS_ACROSS));
}

/** The chunk of floor a point lies in. */
const chunkKey = (x: number, y: number, sizeM: number): string => `${Math.floor(x / sizeM)},${Math.floor(y / sizeM)}`;

/* ---------- the photo pages ---------- */

/** A photo's place on a page: which page, and which square on it (counted along the rows from its top-left). */
export interface TileSlot {
  page: number;
  index: number;
}

/** One side of a page of photos, in pixels. WebGL2 promises at least this much. */
export const PAGE_PX = 2048;
/** A store that shows more photos than this gets the smaller squares, four times as many to a page. */
export const DENSE_PHOTOS = 189;
/** …and keeps them unless its stocking falls to this few, so a store near the line is not laid out again and again. */
export const SPARSE_PHOTOS = 63;

/**
 * Which photo has which square on which page — the part of the atlas that
 * needs no canvas, so it can be tested without one.
 *
 * A page is cut into squares along its rows, and the first square of every
 * page is kept empty: it is what a facing with no photo of its own reads.
 *
 * A photo is given a square when the stocking first shows it and keeps it for
 * as long as it is shown — a facing's corners are written for that square, and
 * must not move under them. Squares whose photos have left the stocking are
 * handed to the next ones, so a long visit full of searches settles on as many
 * pages as the store shows at once.
 *
 * The squares are 256 px while the store shows up to DENSE_PHOTOS photos: the
 * camera never comes nearer than 3 m, so a facing is never magnified past
 * them. A store that shows more takes 128 px squares, to keep its pages few.
 */
export class TilePlanner {
  private slots = new Map<string, TileSlot>();
  private painted = new Set<string>();
  private free: TileSlot[] = [];
  private next = 0;
  /** Squares to a row of a page — 8 (256 px squares) or 16 (128 px). 0 until the first photos are laid out. */
  private perRow = 0;
  private layout = 0;

  /** Squares to a row of a page. */
  squaresPerRow(): number {
    return this.perRow;
  }

  /** Counted up whenever the pages are laid out differently: nothing is where it was on them after that. */
  layoutId(): number {
    return this.layout;
  }

  /**
   * Keep a square for each of these urls, and for nothing else. Returns the
   * urls now sitting on a square another photo was on — what is there has to
   * be wiped off before the new photo is drawn over it.
   */
  claim(urls: Set<string>): Set<string> {
    if (this.perRow === 0 || (this.perRow === 8 && urls.size > DENSE_PHOTOS) || (this.perRow === 16 && urls.size < SPARSE_PHOTOS)) {
      // in here, a page laid out with 16 to a row is being given up for want of photos
      this.perRow = this.perRow !== 16 && urls.size > DENSE_PHOTOS ? 16 : 8;
      this.slots.clear();
      this.painted.clear();
      this.free = [];
      this.next = 0;
      this.layout++;
    }
    const toAPage = this.perRow * this.perRow - 1; // every page but its first square
    const vacated = new Set<string>();
    for (const [url, slot] of this.slots) {
      if (urls.has(url)) continue;
      this.slots.delete(url);
      this.painted.delete(url);
      this.free.push(slot);
    }
    for (const url of urls) {
      if (this.slots.has(url)) continue;
      const reused = this.free.pop();
      if (reused) {
        this.slots.set(url, reused);
        vacated.add(url);
      } else {
        this.slots.set(url, { page: Math.floor(this.next / toAPage), index: 1 + (this.next % toAPage) });
        this.next++;
      }
    }
    return vacated;
  }

  /** The url's square, if it has one. */
  slot(url: string): TileSlot | undefined {
    return this.slots.get(url);
  }

  /** Every url with a square. */
  urls(): Iterable<string> {
    return this.slots.keys();
  }

  /** How many pages the squares are on. */
  pages(): number {
    let max = -1;
    for (const { page } of this.slots.values()) if (page > max) max = page;
    return max + 1;
  }

  isPainted(url: string): boolean {
    return this.painted.has(url);
  }

  markPainted(url: string): void {
    this.painted.add(url);
  }
}

/** One texture the facings share: a square of pixels with the photos drawn into squares on it. */
interface PhotoPage {
  data: Uint8Array;
  texture: THREE.DataTexture;
  /** Squares with something new on them since the GPU last saw the page. */
  pending: Set<number>;
  /** The whole page is to go up again. */
  whole: boolean;
}

/** How long one frame spends drawing photos that have arrived, before the rest wait for the next frame. */
const PHOTOS_A_FRAME_MS = 4;

/**
 * The product photos, on pages the facings share: one texture to a page.
 *
 * A photo is not put on the GPU at its full size, frame after frame. It is
 * scaled to its square once, in main memory, as it arrives, and only that
 * square goes up — in one piece, straight to where it sits on the page. A
 * square is empty until its photo lands on it, and wherever a square is empty
 * — or a cut-out product is see-through — the facing shows its own colour
 * (see photoMaterial).
 *
 * The page holds the photos as they came, sRGB bytes in a plain texture: the
 * GPU is asked for no sRGB format at all. As an sRGB texture the same page
 * goes up eight times slower (measured: 24 ms against 3 ms for a whole page),
 * and the decoding is a line of shader (photoMaterial).
 */
export class PhotoAtlas {
  private planner = new TilePlanner();
  private pages: (PhotoPage | null)[] = [];
  private rects = new Map<string, TileRect>();
  private decoded = new Set<string>();
  private decoding = new Set<string>();
  private scratch: CanvasRenderingContext2D | null;
  private renderer: THREE.WebGLRenderer;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PAGE_PX / 8;
    // read back after every photo: kept in main memory, so the read is no round trip to the GPU
    this.scratch = canvas.getContext('2d', { willReadFrequently: true });
    if (this.scratch) this.scratch.imageSmoothingQuality = 'high'; // lettering stays whole when a photo comes down small
  }

  /** The corner readings a facing with this photo takes. Null: the photo has no square. */
  rect(url: string): TileRect | null {
    return this.rects.get(url) ?? null;
  }

  /**
   * A square for each of these photos, and for no other. Returns whether any
   * photo came to sit on a square it was not on before — every facing's
   * corners are then written for a different place on a page.
   */
  claim(urls: Set<string>): boolean {
    const before = this.planner.layoutId();
    const vacated = this.planner.claim(urls);
    const moved = before !== this.planner.layoutId() || vacated.size > 0;
    if (before !== this.planner.layoutId()) {
      // laid out differently: nothing is where it was
      for (const page of this.pages) {
        if (!page) continue;
        page.data.fill(0);
        page.pending.clear();
        page.whole = true;
      }
    }
    const perRow = this.planner.squaresPerRow();
    const px = PAGE_PX / perRow;
    // half a texel in: a facing must not read into the square next to it
    const pad = 0.5 / PAGE_PX;
    this.rects.clear();
    for (const url of this.planner.urls()) {
      const slot = this.planner.slot(url)!;
      const x = (slot.index % perRow) * px;
      const y = Math.floor(slot.index / perRow) * px;
      this.rects.set(url, {
        page: slot.page,
        u0: x / PAGE_PX + pad,
        u1: (x + px) / PAGE_PX - pad,
        v0: y / PAGE_PX + pad,
        v1: (y + px) / PAGE_PX - pad,
      });
    }
    for (const url of vacated) this.wipe(url);
    // what was decoded for a photo that has left is not kept
    for (const url of this.decoded) if (!urls.has(url)) this.decoded.delete(url);
    for (const url of this.decoding) if (!urls.has(url)) this.decoding.delete(url);
    return moved;
  }

  /**
   * Draw whichever photos have arrived since last time, up to what one frame
   * can spare. Returns whether anything was drawn — the caller draws a frame,
   * which puts it on the GPU and draws the rest. A photo is decoded off the
   * main thread before it is drawn; `onReady` says one has been.
   */
  paint(images: Map<string, HTMLImageElement>, onReady: () => void): boolean {
    if (!this.scratch) return false;
    const started = performance.now();
    let painted = false;
    for (const url of this.planner.urls()) {
      if (this.planner.isPainted(url)) continue;
      const img = images.get(url);
      if (!img?.naturalWidth) continue; // not arrived yet, or broken
      if (!this.decoded.has(url)) {
        if (!this.decoding.has(url)) {
          this.decoding.add(url);
          const settled = () => {
            this.decoded.add(url);
            onReady();
          };
          // a big photo decodes off the main thread: drawn the next time round, without a wait
          img.decode().then(settled, settled);
        }
        continue;
      }
      if (painted && performance.now() - started > PHOTOS_A_FRAME_MS) break; // the rest on the next frame
      const slot = this.planner.slot(url)!;
      const page = this.page(slot.page);
      if (!page) continue;
      const { x, y, px } = this.place(slot);
      this.scratch.canvas.width = this.scratch.canvas.height = px;
      this.scratch.drawImage(img, 0, 0, px, px);
      const shot = this.scratch.getImageData(0, 0, px, px).data;
      // a facing's top edge reads the top of its photo, and a page counts its
      // rows from the bottom: the photo goes in upside down
      for (let row = 0; row < px; row++) {
        const from = row * px * 4;
        const at = ((y + px - 1 - row) * PAGE_PX + x) * 4;
        page.data.set(shot.subarray(from, from + px * 4), at);
      }
      page.pending.add(slot.index);
      this.planner.markPainted(url);
      painted = true;
    }
    return painted;
  }

  /** The texture of a page, for a material to map. */
  texture(page: number): THREE.Texture | null {
    return this.page(page)?.texture ?? null;
  }

  /**
   * Put what was painted since last time on the GPU. Called as a frame is
   * drawn, before three.js draws anything: three.js keeps its own account of
   * what is bound where, and this leaves the GPU exactly as it found it.
   */
  flush(): void {
    const changed: PhotoPage[] = [];
    for (const page of this.pages) if (page && (page.whole || page.pending.size)) changed.push(page);
    if (!changed.length) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    /** The texture three.js holds for a page, once it has put the page on the GPU at all. */
    const onGpu = (page: PhotoPage): WebGLTexture | undefined => (this.renderer.properties.get(page.texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
    const touched = changed.filter((page) => !page.whole && !!onGpu(page));
    for (const page of changed) if (!touched.includes(page)) page.texture.needsUpdate = true; // not on the GPU yet, or all of it changed: three.js puts the whole page up
    if (touched.length) {
      const unit = gl.getParameter(gl.ACTIVE_TEXTURE);
      gl.activeTexture(gl.TEXTURE0);
      const bound = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const perRow = this.planner.squaresPerRow();
      const px = PAGE_PX / perRow;
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, PAGE_PX); // a square is read out of the page, row by row
      for (const page of touched) {
        gl.bindTexture(gl.TEXTURE_2D, onGpu(page)!);
        for (const index of page.pending) {
          const col = (index % perRow) * px;
          const row = Math.floor(index / perRow) * px;
          gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, col);
          gl.pixelStorei(gl.UNPACK_SKIP_ROWS, row);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, col, row, px, px, gl.RGBA, gl.UNSIGNED_BYTE, page.data);
        }
        gl.generateMipmap(gl.TEXTURE_2D); // the far-away facings read the small copies of a photo
      }
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.bindTexture(gl.TEXTURE_2D, bound);
      gl.activeTexture(unit);
    }
    for (const page of changed) {
      page.pending.clear();
      page.whole = false;
    }
  }

  dispose(): void {
    for (const page of this.pages) page?.texture.dispose();
    this.pages = [];
  }

  /** Empty a square: the photo on it has left the stocking, and another is to take its place. */
  private wipe(url: string): void {
    const slot = this.planner.slot(url);
    const page = slot ? this.page(slot.page) : null;
    if (!slot || !page) return;
    const { x, y, px } = this.place(slot);
    for (let line = y; line < y + px; line++) page.data.fill(0, (line * PAGE_PX + x) * 4, (line * PAGE_PX + x + px) * 4);
    page.pending.add(slot.index);
  }

  /** A square's corner on its page, in pixels, and how wide a square is. */
  private place(slot: TileSlot): { x: number; y: number; px: number } {
    const perRow = this.planner.squaresPerRow();
    const px = PAGE_PX / perRow;
    return { x: (slot.index % perRow) * px, y: Math.floor(slot.index / perRow) * px, px };
  }

  /** The page by number, made the first time it is asked for. Null when this device will not give a canvas to draw on. */
  private page(n: number): PhotoPage | null {
    let page = this.pages[n];
    if (page === undefined) {
      if (!this.scratch) {
        page = null;
      } else {
        const data = new Uint8Array(PAGE_PX * PAGE_PX * 4);
        const texture = new THREE.DataTexture(data, PAGE_PX, PAGE_PX, THREE.RGBAFormat, THREE.UnsignedByteType);
        texture.colorSpace = THREE.NoColorSpace; // the photos stay the sRGB bytes they came as: photoMaterial decodes them
        texture.generateMipmaps = true;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.unpackAlignment = 4;
        texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy()); // shelf facings are read at a grazing angle
        page = { data, texture, pending: new Set(), whole: true };
      }
      this.pages[n] = page;
    }
    return page;
  }
}

// A page is transparent wherever a facing's photo has not been painted on it,
// and wherever a cut-out product is see-through. There the facing shows its
// own colour; elsewhere the photo's, untouched by that colour.
const PHOTO_MAP = /* glsl */ `
#ifdef USE_MAP
	vec4 sampledDiffuseColor = sRGBTransferEOTF( texture2D( map, vMapUv ) );
	float photoAlpha = sampledDiffuseColor.a;
	diffuseColor.rgb = mix( diffuseColor.rgb, sampledDiffuseColor.rgb, photoAlpha );
#endif`;
const PHOTO_COLOUR = /* glsl */ `
#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
	diffuseColor.rgb *= mix( vColor.rgb, vec3( 1.0 ), photoAlpha );
	diffuseColor.a *= vColor.a;
#endif`;

/** A material mapping one page of photos, each facing showing its own colour where the page is transparent. */
function photoMaterial(texture: THREE.Texture): THREE.Material {
  const material = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, side: FACE_SIDE });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', PHOTO_MAP)
      .replace('#include <color_fragment>', PHOTO_COLOUR);
  };
  return material;
}

/* ---------- the layers ---------- */

function toMesh(data: MeshData, material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  if (data.uvs) geometry.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false; // it stands at the origin and never moves: the camera does
  return mesh;
}

function toLines(positions: Float32Array, stroke: string, owned: THREE.Material[]): THREE.LineSegments {
  const material = new THREE.LineBasicMaterial({ color: new THREE.Color(stroke) });
  owned.push(material);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const lines = new THREE.LineSegments(geometry, material);
  lines.matrixAutoUpdate = false;
  return lines;
}

function disposeMesh(obj: THREE.Object3D): void {
  (obj as THREE.Mesh).geometry?.dispose();
}

/** What one chunk of a layer is drawn from: its buffers, and which of them the last build used. */
interface Chunk {
  /** The very objects built from the data — the same objects mean nothing changed in this chunk. */
  signature: object[];
  /** drawn solid, each vertex in its face's colour */
  opaque: MeshData[];
  /** drawn see-through, by opacity: the flat markings on the floor */
  faint: Map<number, MeshData[]>;
  /** drawn from a page of photos, by page */
  photos: Map<number, MeshData[]>;
}

const newChunk = (): Chunk => ({ signature: [], opaque: [], faint: new Map(), photos: new Map() });

function sameObjects(a: object[], b: object[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A facing or a built mesh, filed under a number (an opacity, a page): one list to a number. */
function addFace<T>(groups: Map<number, T[]>, key: number, item: T): void {
  const list = groups.get(key);
  if (list) list.push(item);
  else groups.set(key, [item]);
}

/** One part of the floor — a shelf, a wall's segment, what stands on one shelf — built by what its faces are drawn with. */
interface Built {
  /** The faces it was built from: the same array means nothing changed in the part. */
  faces: Face[];
  opaque: MeshData | null;
  faint: Map<number, MeshData>;
  pages: Map<number, MeshData>;
  /** The corner its chunk is found from — that of its first face, however far
   *  the part runs. Null when it has nothing to draw. The chunk is not kept
   *  here: it is found again each time the layer is laid out, in whatever size
   *  the floor is cut into by then. */
  origin: { x: number; y: number } | null;
}

/**
 * A layer split into chunks of floor. Each chunk is a mesh, one more to each
 * opacity it is marked in and to each photo page it shows; three.js asks the
 * GPU for a chunk only while it is on screen. A chunk whose buffers are the
 * same objects as last time is left exactly as it is on the GPU.
 */
class ChunkLayer {
  private chunks = new Map<string, { signature: object[]; meshes: THREE.Object3D[] }>();
  private group = new THREE.Group();
  private pageMaterials = new Map<number, THREE.Material | null>();
  private faintMaterials = new Map<number, THREE.Material>();
  private atlas: PhotoAtlas | null;
  chunkM: number;

  constructor(scene: THREE.Scene, private opaqueMaterial: THREE.Material, atlas: PhotoAtlas | null, chunkM: number) {
    this.atlas = atlas;
    this.chunkM = chunkM;
    scene.add(this.group);
  }

  /** Bring the layer in line with these chunks. */
  sync(chunks: Map<string, Chunk>): void {
    for (const [key, old] of this.chunks) {
      if (chunks.has(key)) continue;
      for (const m of old.meshes) {
        this.group.remove(m);
        disposeMesh(m);
      }
      this.chunks.delete(key);
    }
    for (const [key, next] of chunks) {
      const old = this.chunks.get(key);
      if (old && sameObjects(old.signature, next.signature)) continue;
      if (old) {
        for (const m of old.meshes) {
          this.group.remove(m);
          disposeMesh(m);
        }
      }
      const meshes: THREE.Object3D[] = [];
      const opaque = mergeMeshes(next.opaque);
      if (opaque) meshes.push(toMesh(opaque, this.opaqueMaterial));
      for (const [alpha, parts] of next.faint) {
        const data = mergeMeshes(parts);
        if (data) meshes.push(toMesh(data, this.faintMaterial(alpha)));
      }
      for (const [page, parts] of next.photos) {
        const data = mergeMeshes(parts);
        const material = this.pageMaterial(page);
        if (data && material) meshes.push(toMesh(data, material));
      }
      for (const m of meshes) this.group.add(m);
      this.chunks.set(key, { signature: next.signature, meshes });
    }
  }

  /** The floor is cut differently: every chunk goes, to be laid out again in the new size. True when the size changed. */
  resize(chunkM: number): boolean {
    if (chunkM === this.chunkM) return false;
    this.chunkM = chunkM;
    this.clear();
    return true;
  }

  clear(): void {
    for (const old of this.chunks.values()) {
      for (const m of old.meshes) {
        this.group.remove(m);
        disposeMesh(m);
      }
    }
    this.chunks.clear();
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    for (const material of this.pageMaterials.values()) material?.dispose();
    for (const material of this.faintMaterials.values()) material.dispose();
  }

  /** One material to a photo page, mapping that page's texture. */
  private pageMaterial(page: number): THREE.Material | null {
    let material = this.pageMaterials.get(page);
    if (material === undefined) {
      const texture = this.atlas?.texture(page) ?? null;
      material = texture ? photoMaterial(texture) : null;
      this.pageMaterials.set(page, material);
    }
    return material;
  }

  private faintMaterial(alpha: number): THREE.Material {
    let material = this.faintMaterials.get(alpha);
    if (!material) {
      // it lies on the floor under everything: never writing depth, it cannot hide a thing behind it
      material = new THREE.MeshBasicMaterial({ vertexColors: true, side: FACE_SIDE, transparent: true, opacity: alpha, depthWrite: false });
      this.faintMaterials.set(alpha, material);
    }
    return material;
  }
}

/**
 * A layer drawn whole — too little to be worth cutting up: the floor slab and
 * its grid, the route. Rebuilt only when its faces are not the array they were.
 */
class WholeLayer {
  private group = new THREE.Group();
  private faces: Face[] | null = null;
  private owned: THREE.Material[] = [];

  constructor(scene: THREE.Scene, private opaqueMaterial: THREE.Material, private onTop = false) {
    if (onTop) this.group.renderOrder = 20; // after every other transparent thing
    scene.add(this.group);
  }

  set(faces: Face[]): void {
    if (faces === this.faces) return;
    this.faces = faces;
    this.drop();
    const opaque: Face[] = [];
    const byAlpha = new Map<number, Face[]>();
    for (const f of faces) {
      if (f.line || f.pts.length < 3) continue;
      // drawn over the shelves, the route is also a little see-through
      const alpha = this.onTop ? Math.min(f.alpha ?? 1, ROUTE_ALPHA) : (f.alpha ?? 1);
      if (alpha < 1) addFace(byAlpha, alpha, f);
      else opaque.push(f);
    }
    const solid = buildMesh(opaque);
    if (solid) this.group.add(toMesh(solid, this.opaqueMaterial));
    for (const { positions, stroke } of buildLines(faces)) this.group.add(toLines(positions, stroke, this.owned));
    for (const [alpha, list] of byAlpha) {
      const data = buildMesh(list);
      if (!data) continue;
      // it lies on the floor under everything: never writing depth, it cannot hide a thing behind it
      const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: FACE_SIDE, transparent: true, opacity: alpha, depthWrite: false });
      if (this.onTop) material.depthTest = false;
      this.owned.push(material);
      this.group.add(toMesh(data, material));
    }
  }

  private drop(): void {
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      disposeMesh(child);
    }
    for (const material of this.owned) material.dispose();
    this.owned = [];
  }

  dispose(): void {
    this.drop();
    this.group.removeFromParent();
  }
}

/* ---------- the scene ---------- */

/**
 * The WebGL view of one floor: the floor, the fixtures on it, the stocking on
 * their faces and the route, under one camera. A layer's data is replaced
 * when the data behind it changes — orbiting only moves the camera.
 */
export class GlScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(50, 1, GL_NEAR, GL_FAR);
  private opaqueMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: FACE_SIDE });
  private atlas: PhotoAtlas;
  private ground: WholeLayer;
  private route: WholeLayer;
  private fixtures: ChunkLayer;
  private stock: ChunkLayer;
  /** What each part was built into, by id — kept while that part's faces are the same array they were. */
  private built = { fixtures: new Map<string, Built>(), stock: new Map<string, Built>() };
  /** The parts each layer was last given: what it is laid out again from when the floor is cut differently. */
  private shown = { fixtures: null as Iterable<[string, Face[]]> | null, stock: null as Iterable<[string, Face[]]> | null };
  private shownPhotos: Set<string> = new Set();
  private floor: { w: number; h: number } | null = null;
  private sized = { w: 0, h: 0, dpr: 0 };
  private disposed = false;

  /** Throws when no WebGL2 context can be had — the caller shows the map another way then. */
  constructor(
    canvas: HTMLCanvasElement,
    /** The device took the context away (a tab restored after a long sleep, a GPU reset). Not called for this scene's own dispose(). */
    onContextLost?: () => void
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0); // see-through: the page's sky gradient shows behind
    this.atlas = new PhotoAtlas(this.renderer);
    this.ground = new WholeLayer(this.scene, this.opaqueMaterial);
    this.fixtures = new ChunkLayer(this.scene, this.opaqueMaterial, null, MIN_CHUNK_M);
    this.stock = new ChunkLayer(this.scene, this.opaqueMaterial, this.atlas, MIN_CHUNK_M);
    this.route = new WholeLayer(this.scene, this.opaqueMaterial, true);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); // acknowledge the loss, so the device can give the context back
      if (!this.disposed) onContextLost?.();
    });
  }

  /**
   * The floor slab, its grid and how big the floor is — which settles how the
   * other layers are cut into chunks. When that changes, the fixtures and the
   * stocking are laid out again in the new chunks from the parts they were
   * last given: nothing else hands them over for a floor of another size, and
   * they are not built again to do it.
   */
  setGround(faces: Face[], widthM: number, heightM: number): void {
    if (!this.floor || this.floor.w !== widthM || this.floor.h !== heightM) {
      this.floor = { w: widthM, h: heightM };
      const size = chunkSizeFor(widthM, heightM);
      const refit = this.fixtures.resize(size);
      this.stock.resize(size);
      if (refit) {
        if (this.shown.fixtures) this.syncParts(this.fixtures, this.built.fixtures, this.shown.fixtures, false);
        if (this.shown.stock) this.syncParts(this.stock, this.built.stock, this.shown.stock, true);
      }
    }
    this.ground.set(faces);
  }

  /** A layer's parts, kept for the next time the layer has to be laid out again. */
  private static keep(parts: Iterable<[string, Face[]]>): Iterable<[string, Face[]]> {
    return parts instanceof Map ? parts : [...parts]; // a Map can be walked again; anything else may be a one-way iterator
  }

  /**
   * The fixtures, one list of faces to a part of one (sceneBuild's
   * fixtureParts). A list that is the same array as it was last time is not
   * built again, and the chunk it lies in — holding the same buffers — stays
   * on the GPU: moving one shelf costs that shelf.
   */
  setFixtures(parts: Iterable<[string, Face[]]>): void {
    this.shown.fixtures = GlScene.keep(parts);
    this.syncParts(this.fixtures, this.built.fixtures, parts, false);
  }

  /**
   * What stands on the shelves, one list of faces to a shelf. Kept as the
   * fixtures are, so a hover that lifts one facing costs the one shelf it
   * stands on — the rest keep their buffers, on the GPU where they were.
   *
   * `photos` is every photo the stocking shows: a photo new to the map is
   * given a square on a page, and when any square moves every facing's corners
   * are written anew.
   */
  setStock(parts: Iterable<[string, Face[]]>, photos: Set<string>): void {
    // the photos are asked about only when one is new to the map or one has gone
    if (photos.size !== this.shownPhotos.size || [...photos].some((url) => !this.shownPhotos.has(url))) {
      this.shownPhotos = photos;
      if (this.atlas.claim(photos)) this.built.stock.clear();
    }
    this.shown.stock = GlScene.keep(parts);
    this.syncParts(this.stock, this.built.stock, parts, true);
  }

  /** The route's ribbon, drawn over the shelves it passes. */
  setRoute(faces: Face[]): void {
    this.route.set(faces);
  }

  /**
   * Draw whichever photos have arrived since last time. Returns whether any
   * was drawn — a frame is wanted then, which puts it on the GPU and draws
   * more. `onReady` is called when a photo has finished decoding.
   */
  setPhotos(images: Map<string, HTMLImageElement>, onReady: () => void): boolean {
    return this.atlas.paint(images, onReady);
  }

  render(cam: Camera3D, w: number, h: number, dpr: number): void {
    if (w < 1 || h < 1) return;
    if (this.sized.w !== w || this.sized.h !== h || this.sized.dpr !== dpr) {
      this.sized = { w, h, dpr };
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false); // the canvas's CSS size is the page's business
    }
    this.atlas.flush();
    aimCamera(this.camera, cam, w, h);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.fixtures.dispose();
    this.stock.dispose();
    this.ground.dispose();
    this.route.dispose();
    this.atlas.dispose();
    this.opaqueMaterial.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss(); // browsers allow only a handful of live contexts
  }

  /** What the last frame asked of the GPU — for measuring. */
  stats(): { calls: number; triangles: number; geometries: number; textures: number } {
    const { render, memory } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures };
  }

  /** Bring a chunked layer in line with these parts: built again only where the faces are not the array they were. */
  private syncParts(layer: ChunkLayer, kept: Map<string, Built>, parts: Iterable<[string, Face[]]>, photos: boolean): void {
    const chunks = new Map<string, Chunk>();
    const shown = new Set<string>();
    for (const [id, faces] of parts) {
      shown.add(id);
      let part = kept.get(id);
      if (!part || part.faces !== faces) {
        part = this.buildPart(faces, photos);
        kept.set(id, part);
      }
      if (!part.origin) continue;
      const key = chunkKey(part.origin.x, part.origin.y, layer.chunkM);
      const chunk = chunks.get(key) ?? newChunk();
      if (part.opaque) {
        chunk.signature.push(part.opaque);
        chunk.opaque.push(part.opaque);
      }
      for (const [alpha, data] of part.faint) {
        chunk.signature.push(data);
        addFace(chunk.faint, alpha, data);
      }
      for (const [page, data] of part.pages) {
        chunk.signature.push(data);
        addFace(chunk.photos, page, data);
      }
      chunks.set(key, chunk);
    }
    for (const id of kept.keys()) if (!shown.has(id)) kept.delete(id);
    layer.sync(chunks);
  }

  /** One part's faces, sorted by what they are drawn with: solid, see-through, or a page of photos. */
  private buildPart(faces: Face[], photos: boolean): Built {
    const solid: Face[] = [];
    const faint = new Map<number, Face[]>();
    const pages = new Map<number, Face[]>();
    for (const f of faces) {
      if (f.line || f.pts.length < 3) continue;
      const tile = photos && f.photo && f.pts.length === 4 ? this.atlas.rect(f.photo) : null;
      if (tile) addFace(pages, tile.page, f);
      else if ((f.alpha ?? 1) < 1) addFace(faint, f.alpha!, f);
      else solid.push(f);
    }
    const part: Built = { faces, opaque: buildMesh(solid), faint: new Map(), pages: new Map(), origin: null };
    for (const [alpha, list] of faint) {
      const data = buildMesh(list);
      if (data) part.faint.set(alpha, data);
    }
    for (const [page, list] of pages) part.pages.set(page, buildMesh(list, (f) => this.atlas.rect(f.photo!))!);
    const first = faces[0]?.pts[0];
    if (first && (part.opaque || part.faint.size || part.pages.size)) part.origin = first;
    return part;
  }
}
