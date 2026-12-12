/** The 3D map's engine, from first paint to last. three.js draws the raster
 *  (lib/threeScene's GlScene) on a canvas of its own under the map's; the two
 *  canvases are kept to the size of the map's box, at the device's pixel
 *  ratio; the scene is let go when the map goes; and where WebGL cannot be
 *  had — none is given, or the device takes its context back — the map is
 *  told, so the caller can show the floor another way. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GlScene } from '../../lib/threeScene'; // loaded on demand — see the raster effect

/** How big the map is drawn, in CSS pixels. */
export interface MapSize {
  w: number;
  h: number;
}

export function useGlScene({ onUnavailable }: {
  /** WebGL could not be had on this device — none is given, or the context was
   *  lost — so the map cannot be drawn. The caller shows the floor another way. */
  onUnavailable?: () => void;
}) {
  /** The canvas above the raster — labels, markers, the pointer. Its box is the map's size. */
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<MapSize>({ w: 800, h: 600 });

  // ---- the raster ----
  // three.js draws the map, from the moment its module is in and a context
  // was had (WebGL2, which every current browser gives). The module is
  // loaded when the map first mounts: a visitor who never opens a 3D map
  // never downloads it.
  const [glReady, setGlReady] = useState(false);
  const [glFailed, setGlFailed] = useState(false);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GlScene | null>(null);
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  useEffect(() => {
    const canvas = glCanvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let scene: GlScene | null = null;
    (async () => {
      try {
        const { GlScene, webglAvailable } = await import('../../lib/threeScene');
        if (cancelled) return;
        if (!webglAvailable()) throw new Error('WebGL2 is not available on this device');
        scene = new GlScene(canvas, () => {
          // the device took its context back (a tab restored after a long sleep, a GPU reset)
          sceneRef.current = null;
          setGlReady(false);
          setGlFailed(true);
          onUnavailableRef.current?.();
        });
        sceneRef.current = scene;
        setGlReady(true);
      } catch {
        if (cancelled) return;
        setGlFailed(true);
        onUnavailableRef.current?.();
      }
    })();
    return () => {
      cancelled = true;
      sceneRef.current = null;
      setGlReady(false);
      scene?.dispose();
    };
  }, []);

  // observe container size
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize({ w: r.width, h: r.height });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  // said only if the module takes a moment, so a quick load shows no flicker of a hint
  const [slowToReady, setSlowToReady] = useState(false);
  useEffect(() => {
    if (glReady || glFailed) return;
    const timer = window.setTimeout(() => setSlowToReady(true), 300);
    return () => window.clearTimeout(timer);
  }, [glReady, glFailed]);
  const preparing = !glReady && !glFailed && slowToReady;

  /** The canvas above the raster, kept to the size given at the device pixel
   *  ratio, and its 2D context — null when it has none. */
  const overlayContext = useCallback((at: MapSize): { ctx: CanvasRenderingContext2D; dpr: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(at.w * dpr) || canvas.height !== Math.round(at.h * dpr)) {
      canvas.width = Math.round(at.w * dpr);
      canvas.height = Math.round(at.h * dpr);
    }
    const ctx = canvas.getContext('2d');
    return ctx ? { ctx, dpr } : null;
  }, []);

  return {
    canvasRef,
    glCanvasRef,
    sceneRef,
    size,
    ready: glReady,
    failed: glFailed,
    preparing,
    overlayContext,
  };
}
