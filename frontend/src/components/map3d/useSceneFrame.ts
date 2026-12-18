/** One frame of the 3D map: the raster, then the overlay over it — labels,
 *  markers, hit positions — on the transparent canvas above. Whatever changes
 *  (the camera, the stocking, a photo landing) asks for a frame; the drawing
 *  reads what to show as it is drawn, so it keeps one identity from the first
 *  frame to the last and nothing that asks for one is bound to a render. */
import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { drawOverlay, type AisleHit, type Camera3D, type MapTheme, type Pin3D, type PinHit } from '../../lib/render3d';
import type { AisleSign } from '../../lib/aisleInfo';
import type { GlScene } from '../../lib/threeScene';
import type { MapElement } from '../../types';
import type { WorldPt } from '../../lib/geometry';
import type { MapSize } from './useGlScene';

export function useSceneFrame({
  sceneRef, size, overlayContext, camRef, hitsRef, drawRef, requestDraw,
  cam, images, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, ready, failed, aisleSigns,
}: {
  sceneRef: RefObject<GlScene | null>;
  size: MapSize;
  overlayContext: (at: MapSize) => { ctx: CanvasRenderingContext2D; dpr: number } | null;
  camRef: RefObject<Camera3D>;
  hitsRef: RefObject<{ pins: PinHit[]; aisles: AisleHit[] }>;
  drawRef: RefObject<() => void>;
  requestDraw: () => void;
  /** The camera as this render has it — a change of it is a frame to draw. */
  cam: Camera3D;
  /** Every product photo that has arrived, by url. */
  images: Map<string, HTMLImageElement>;
  elements: MapElement[];
  route?: WorldPt[] | null;
  pins: Pin3D[];
  /** Multi-stop trip: numbered markers at each ordered stop (A1). */
  tripStops?: { productId: string; name: string; point: WorldPt }[];
  theme: MapTheme;
  edit: boolean;
  selectedId?: string | null;
  /** A13: what each aisle's sign says, by element id. */
  aisleSigns?: Map<string, AisleSign>;
  /** edit mode: the element id a click would select — the overlay strokes its preview outline. */
  hoverPick: string | null;
  ready: boolean;
  failed: boolean;
}) {
  // what a frame shows, read as it is drawn: the drawing keeps one identity,
  // so the effects and listeners that ask for frames need not be bound to a render
  const latest = useRef({ size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns });
  latest.current = { size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns };

  /** One frame: the raster, then the overlay over it — labels, markers, hit
   *  positions — on the transparent canvas above. */
  const draw = useCallback(() => {
    const overlay = overlayContext(latest.current.size);
    if (!overlay) return;
    const { ctx, dpr } = overlay;
    const { size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns } = latest.current;
    const c = camRef.current;
    const scene = sceneRef.current;
    if (scene) scene.render(c, size.w, size.h, dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    hitsRef.current = drawOverlay(ctx, size.w, size.h, c, elements, {
      route,
      pins,
      routeStart: route && route.length > 1 ? route[0] : null,
      tripStops,
      theme,
      selectedId: edit ? selectedId : null,
      hoverId: edit ? hoverPick : null,
      aisleSigns,
    }, theme);
    // photos that arrived are drawn a frame's worth at a time: each frame draws more
    if (scene && scene.setPhotos(images, requestDraw)) requestDraw();
  }, [overlayContext, camRef, sceneRef, hitsRef, images, requestDraw]);
  drawRef.current = draw;

  // a frame for every change the camera or the overlay shows
  useEffect(() => {
    requestDraw();
  }, [cam, size, elements, route, theme, edit, selectedId, hoverPick, ready, failed, pins, tripStops, aisleSigns, requestDraw]);
}
