/** Where the 3D map is seen from, this instant, and how a frame is asked for.
 *  The camera is the parent's — it lives there so toggling 2D↔3D doesn't
 *  reset the angle — but a move is noted here at once, before React gets
 *  round to re-rendering, so the next pointer event of a drag builds on it
 *  and the next frame draws it. Frames are asked for through here, at most
 *  one per display refresh; the drawing itself is useSceneFrame's. */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { distMaxFor, type AisleHit, type Camera3D, type PinHit } from '../../lib/render3d';
import type { Floor } from '../../types';
import type { MapSize } from './useGlScene';

export function useSceneCamera({ cam, floor, size, onCamera }: {
  /** Where the camera is this render: the parent's, or the one fitted to the floor. */
  cam: Camera3D;
  floor: Floor;
  size: MapSize;
  onCamera: (c: Camera3D) => void;
}) {
  const setCam = onCamera;
  /** The one camera glide in flight (useCameraCommands): a new one, or a pointer going down, ends the last. */
  const tweenSignal = useRef({ cancelled: false });
  /** Where every tappable thing stood in the last frame, in screen px — useSceneFrame writes it, the pointer reads it. */
  const hitsRef = useRef<{ pins: PinHit[]; aisles: AisleHit[] }>({ pins: [], aisles: [] });
  const camRef = useRef(cam);
  camRef.current = cam;
  // how far the eye may be pulled back on THIS canvas: a view fitted to a
  // narrow one sits beyond the plain ceiling, and must still zoom from there
  const distMax = useMemo(() => distMaxFor(floor, size.w / size.h), [floor, size.w, size.h]);
  // …read through a ref by the always-attached wheel listener, which must not go stale
  const distMaxRef = useRef(distMax);
  distMaxRef.current = distMax;

  /** One frame's drawing — useSceneFrame's, which comes once all a frame shows is known. */
  const drawRef = useRef<() => void>(() => {});
  const frameReq = useRef(0);

  /** Coalesce: at most one frame per display refresh, however many asks arrive. */
  const requestDraw = useCallback(() => {
    if (frameReq.current) return;
    frameReq.current = requestAnimationFrame(() => {
      frameReq.current = 0;
      drawRef.current();
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(frameReq.current), []);

  /**
   * Move the camera. The new position is noted at once — not once React gets
   * round to re-rendering — so the next pointer event of the same drag builds
   * on it, and the next frame draws it. Bound to just what it reads, so the
   * wheel listener that uses it is not re-attached per render.
   */
  const moveCam = useCallback(
    (next: Camera3D) => {
      camRef.current = next;
      setCam(next);
      requestDraw();
    },
    [setCam, requestDraw]
  );

  return { camRef, distMax, distMaxRef, tweenSignal, hitsRef, drawRef, requestDraw, moveCam };
}
