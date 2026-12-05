/**
 * The classic renderer's frame: the Canvas2D pass over the faces of a floor
 * (BSP-ordered), under the overlay both engines share.
 */
import { type Camera3D, DEFAULT_FOV, NEAR, camToScreen, cameraEye, clipPolygonNear, toCamera } from './camera3d';
import { type Face, affineFor, quadSkew } from './faces';
import { traverseFaceBSP } from './bsp';
import { MODERN_THEME } from './mapColors';
import { type MapElement } from '../types';
import { type ClassicFrameInput, type SceneHits, drawOverlay } from './overlay';

/**
 * Draw one frame. Returns projected pin + aisle-symbol positions for hit-testing.
 * Faces straddling the camera are clipped against the near plane, not skipped;
 * the draw order is the exact BSP back-to-front traversal.
 */
export function renderScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cam: Camera3D,
  elements: MapElement[],
  input: ClassicFrameInput
): SceneHits {
  const fov = cam.fov ?? DEFAULT_FOV;
  const theme = input.theme ?? MODERN_THEME;
  interface Draw {
    face: Face;
    spts: { x: number; y: number }[];
  }
  const projectFace = (face: Face): Draw | null => {
    const cams = face.pts.map((p) => toCamera(cam, p));
    if (cams.every((c) => c.depth < NEAR)) return null;
    let vis = cams;
    if (cams.some((c) => c.depth < NEAR)) vis = clipPolygonNear(cams);
    if (!vis || vis.length < 2) return null;
    const spts = vis.map((c) => camToScreen(c, w, h, fov));
    // screen-space cull: skip the path+fill entirely for faces fully outside
    // the canvas (a zoomed-in big-box scene keeps most of its faces off-screen)
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of spts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (maxX < -80 || minX > w + 80 || maxY < -80 || minY > h + 80) return null;
    return { face, spts };
  };

  // exact back-to-front order for this camera — nothing disappears, and
  // "which shape is in front" is resolved geometrically, not by heuristic
  const draws: Draw[] = [];
  const ordered: Face[] = [];
  for (const { node } of input.bsp) traverseFaceBSP(node, cameraEye(cam), ordered);
  for (const face of ordered) {
    const d = projectFace(face);
    if (d) draws.push(d);
  }

  // sky → ground backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, theme.skyTop);
  bg.addColorStop(1, theme.skyBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.lineJoin = 'round';
  const drawFace = ({ face, spts }: { face: Face; spts: { x: number; y: number }[] }) => {
    ctx.beginPath();
    ctx.moveTo(spts[0].x, spts[0].y);
    for (let i = 1; i < spts.length; i++) ctx.lineTo(spts[i].x, spts[i].y);
    if (face.line) {
      ctx.strokeStyle = face.stroke ?? '#ccc';
      ctx.lineWidth = face.lw ?? 1;
      ctx.stroke();
      return;
    }
    ctx.closePath();
    if (face.fill) {
      ctx.globalAlpha = face.alpha ?? 1;
      ctx.fillStyle = face.fill;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (face.stroke) {
      ctx.strokeStyle = face.stroke;
      ctx.lineWidth = face.lw ?? 1;
      ctx.stroke();
    }
    // a facing's product photo, painted into the quad: only once it is big
    // enough to read (≥ 10 px on the short side) and only while the quad is
    // near-parallelogram — at a grazing angle the affine stretch would sit
    // visibly wrong, so the flat fill stands in until the camera is kinder
    const img = face.photo && spts.length === 4 ? input.images?.get(face.photo) : undefined;
    if (img && img.naturalWidth > 0) {
      const minSide = Math.min(
        Math.hypot(spts[1]!.x - spts[0]!.x, spts[1]!.y - spts[0]!.y),
        Math.hypot(spts[3]!.x - spts[0]!.x, spts[3]!.y - spts[0]!.y)
      );
      if (minSide >= 10 && quadSkew(spts) <= 0.25) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(spts[0]!.x, spts[0]!.y);
        for (let i = 1; i < spts.length; i++) ctx.lineTo(spts[i]!.x, spts[i]!.y);
        ctx.closePath();
        ctx.clip();
        const [a, b, c, d2, e, f] = affineFor(spts[0]!, spts[1]!, spts[3]!);
        ctx.transform(a, b, c, d2, e, f);
        ctx.drawImage(img, 0, 0, 1, 1);
        ctx.restore();
      }
    }
  };
  for (const d of draws) drawFace(d);
  // overlay pass (route): always visible, even across shelf blocks
  if (input.overlayFaces?.length) {
    for (const raw of input.overlayFaces) {
      const d = projectFace(raw);
      if (d) {
        if (d.face.fill) d.face = { ...d.face, alpha: Math.min(d.face.alpha ?? 1, 0.9) };
        drawFace(d);
      }
    }
  }

  // markers, labels and hit positions — the screen-space pass both engines share
  return drawOverlay(ctx, w, h, cam, elements, input, theme);
}
