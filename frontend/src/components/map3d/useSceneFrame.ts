/** One frame of the 3D map: the raster, then the overlay over it — labels,
 *  markers, hit positions — on the transparent canvas above. Whatever changes
 *  (the camera, the stocking, a photo landing) asks for a frame; the drawing
 *  reads what to show as it is drawn, so it keeps one identity from the first
 *  frame to the last and nothing that asks for one is bound to a render. */
import { useCallback, useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { drawOverlay, type AisleHit, type Camera3D, type FloatingIcons, type MapTheme, type Pin3D, type PinHit } from '../../lib/render3d';
import { DEFAULT_FOV } from '../../lib/camera3d';
import type { AisleSign } from '../../lib/aisleInfo';
import type { GlScene } from '../../lib/threeScene';
import type { MapElement } from '../../types';
import type { WorldPt } from '../../lib/geometry';
import type { MapSize } from './useGlScene';

export function useSceneFrame({
  sceneRef, size, overlayContext, camRef, hitsRef, drawRef, requestDraw,
  cam, images, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, ready, failed, aisleSigns, onZoom, labels, floatingIcons,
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
  /** A16: the view's zoom, told as each frame is drawn — pixels to a metre of
   *  floor where the camera looks. */
  onZoom?: (ppm: number) => void;
  /** A17: whether the map's own labels are on (the search's switch). */
  labels?: boolean;
  /** A24: which floating icons the frame draws — every one, or the ways in alone. */
  floatingIcons?: FloatingIcons;
  /** edit mode: the element id a click would select — the overlay strokes its preview outline. */
  hoverPick: string | null;
  ready: boolean;
  failed: boolean;
}) {
  // what a frame shows, read as it is drawn: the drawing keeps one identity,
  // so the effects and listeners that ask for frames need not be bound to a render
  const latest = useRef({ size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns, labels, floatingIcons });
  latest.current = { size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns, labels, floatingIcons };
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;

  /** One frame: the raster, then the overlay over it — labels, markers, hit
   *  positions — on the transparent canvas above. */
  const draw = useCallback(() => {
    const overlay = overlayContext(latest.current.size);
    if (!overlay) return;
    const { ctx, dpr } = overlay;
    const { size, elements, route, pins, tripStops, theme, edit, selectedId, hoverPick, aisleSigns, labels, floatingIcons } = latest.current;
    const c = camRef.current;
    const scene = sceneRef.current;
    if (scene) scene.render(c, size.w, size.h, dpr);
    // A16: the zoom where the camera looks, as this frame has it — the parent's
    // labels key reads it to know which section is open
    onZoomRef.current?.(size.h / 2 / Math.tan((c.fov ?? DEFAULT_FOV) / 2) / c.dist);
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
      labels,
      floatingIcons,
    }, theme);
    // photos that arrived are drawn a frame's worth at a time: each frame draws more
    if (scene && scene.setPhotos(images, requestDraw)) requestDraw();
  }, [overlayContext, camRef, sceneRef, hitsRef, images, requestDraw]);
  drawRef.current = draw;

  // a frame for every change the camera or the overlay shows
  useEffect(() => {
    requestDraw();
  }, [cam, size, elements, route, theme, edit, selectedId, hoverPick, ready, failed, pins, tripStops, aisleSigns, labels, floatingIcons, requestDraw]);
}
