/** The product photos the facings are painted with. Each is asked for once
 *  the stocking first names it and kept for the map's life, through redraws;
 *  arrivals reach the renderer through a tick, so a burst of them is one
 *  redraw — and each frame paints a few, not the lot. */
import { useEffect, useRef, useState } from 'react';
import { PhotoStore } from '../../lib/photoStore';
import type { Face } from '../../lib/render3d';
import type { GlScene } from '../../lib/threeScene';

/** The least time between the renderer being told that photos have arrived
 *  (PhotoStore): often enough that they appear promptly, seldom enough that a
 *  thousand of them do not redraw the map a thousand times. */
const PHOTO_TICK_MS = 250;

export function useScenePhotos({ layer, photoUrls, stockParts, requestDraw }: {
  /** The layers' way in to the scene (useSceneLayers): hands what is given, then asks for a frame. */
  layer: (hand: (scene: GlScene) => void) => void;
  /** Every photo the stocking shows: a changed pin set is a new set to ask for. */
  photoUrls: Set<string>;
  stockParts: Map<string, Face[]>;
  /** Asks for a frame — given to the scene as the photo tick's way of saying a photo has finished decoding. */
  requestDraw: () => void;
}) {
  // the product photos the facings are painted with, by url (PhotoStore): each
  // is asked for once the stocking first names it, kept for the map's life —
  // through redraws — and its arrival reaches the renderer through a tick.
  // The photos themselves are a ref: the render effects must not re-run for
  // the map, only for the tick, which a burst of arrivals shares.
  const [photoTick, setPhotoTick] = useState(0);
  const photos = useRef<PhotoStore<HTMLImageElement> | null>(null);
  photos.current ??= new PhotoStore<HTMLImageElement>(() => setPhotoTick((t) => t + 1), PHOTO_TICK_MS);
  useEffect(() => {
    // announced only while the map is drawing (React's rehearsal mount in development is closed again at once)
    const store = photos.current!;
    store.open();
    return () => store.close();
  }, []);
  useEffect(() => {
    photos.current!.request(photoUrls);
  }, [photoUrls]);
  // photos that have arrived are drawn at once — when they land, and when the
  // stocking first names one that is already here: no facing shows bare that need not
  useEffect(() => {
    layer((scene) => {
      if (scene.setPhotos(photos.current!.images, requestDraw)) requestDraw();
    });
  }, [layer, stockParts, photoUrls, photoTick, requestDraw]);
  return { images: photos.current!.images };
}
