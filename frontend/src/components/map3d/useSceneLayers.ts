/** What the raster is drawn from. The stocking, the floor, the fixtures and
 *  the route are worked out as faces when the data behind them changes — never
 *  for a camera move — and each is handed to the scene when it changes. A
 *  shelf's faces are kept while its facings are the same as last time, so a
 *  hover that lifts one facing costs the one shelf it stands on. Also where
 *  every tappable item stands, for the overlay. */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import type { Floor, MapElement } from '../../types';
import { groupDisplayName, groupLabelHidden as groupNameHidden, locationFlags, metaOf, metaString } from '../../types';
import {
  groundFaces, fixtureParts, routeFaces, stockFaces as buildStockFaces,
  type Face, type MapTheme, type Pin3D, type StockItem,
} from '../../lib/render3d';
import type { GlScene } from '../../lib/threeScene';
import { shelfAnchor, type WorldPt } from '../../lib/geometry';
import { buildStocking, sameStocking, stockingIsHeavy, HEAVY_PINS, type Pin } from '../../lib/stocking';
import { shelfBoardZs, shelfItemSize } from '../../lib/shelfLayout';

export function useSceneLayers({
  floor, elements, stockPins, pins, focusPinId, focusPinIds, showItems, stockFaces, fullStocking,
  route, theme, hoverPinLocId, sceneRef, ready, requestDraw,
}: {
  floor: Floor;
  elements: MapElement[];
  /** All pins on the floor — drives the visual product blocks on the shelf faces. */
  stockPins: Pin[];
  pins: Pin[];
  focusPinId?: string | null;
  focusPinIds?: string[] | null;
  showItems: boolean;
  stockFaces: boolean;
  fullStocking: boolean;
  route?: WorldPt[] | null;
  theme: MapTheme;
  /** The product facing under the pointer (location id) — lifts its stack. */
  hoverPinLocId: string | null;
  sceneRef: RefObject<GlScene | null>;
  ready: boolean;
  requestDraw: () => void;
}) {
  // visual product blocks on the shelf faces, from every pinned item on this
  // floor — off (stockFaces=false) for clean, pin-free maps. On very full
  // floors (big-box demo) the squares dominate the render budget, so there
  // they draw ONLY in the searched item's local area, and not at all until
  // something is searched (stocking.ts) — unless fullStocking, the
  // experimental switch, stocks every shelf. Hover highlighting stays off on
  // those floors: the stocking would be worked out again for every pin on the
  // floor at each hover crossing.
  const heavy = stockingIsHeavy(stockPins.length, showItems, fullStocking);
  const hoverLoc = heavy || stockPins.length > HEAVY_PINS ? null : hoverPinLocId;
  const stocking = useMemo<StockItem[]>(
    () => (stockFaces ? buildStocking(stockPins, elements, { focusPinId, focusPinIds, hoverLoc }, heavy) : []),
    [stockPins, elements, stockFaces, focusPinId, focusPinIds, hoverLoc, heavy]
  );

  // every photo the stocking shows — what the photo store is asked for (useScenePhotos)
  const photoUrls = useMemo(() => new Set(stocking.map((s) => s.photo).filter((u): u is string => !!u)), [stocking]);

  // what stands on each shelf, and the faces it is drawn as. A shelf's faces
  // are kept while its facings are the same as last time, so a hover that
  // lifts one facing is one shelf's faces built again — and the one chunk of
  // the floor that shelf stands in, put on the GPU again (threeScene.ts).
  const shelfStock = useRef(new Map<string, { items: StockItem[]; faces: Face[] }>());
  const stockParts = useMemo(() => {
    const by = new Map<string, StockItem[]>();
    for (const it of stocking) {
      const key = it.shelf ?? '';
      const list = by.get(key);
      if (list) list.push(it);
      else by.set(key, [it]);
    }
    const next = new Map<string, { items: StockItem[]; faces: Face[] }>();
    const parts = new Map<string, Face[]>();
    for (const [key, items] of by) {
      const old = shelfStock.current.get(key);
      const faces = old && sameStocking(old.items, items) ? old.faces : buildStockFaces(items);
      next.set(key, { items, faces });
      parts.set(key, faces);
    }
    shelfStock.current = next;
    return parts;
  }, [stocking]);

  // the floor, and the fixtures: each element's faces are built once per
  // change to that element, so dragging a shelf across the floor costs it
  const ground = useMemo(() => groundFaces(floor, theme), [floor, theme]);
  const fixtureCache = useRef(new Map<string, { el: MapElement; theme: MapTheme; parts: [string, Face[]][] }>());
  const fixtureFaces = useMemo(() => {
    const next = new Map<string, { el: MapElement; theme: MapTheme; parts: [string, Face[]][] }>();
    const parts = new Map<string, Face[]>();
    for (const el of elements) {
      const old = fixtureCache.current.get(el.id);
      const own = old && old.el === el && old.theme === theme ? old.parts : fixtureParts(el, theme);
      next.set(el.id, { el, theme, parts: own });
      for (const [key, faces] of own) parts.set(key, faces);
    }
    fixtureCache.current = next;
    return parts;
  }, [elements, theme]);
  // the route is drawn over the shelves it passes, never behind them: a layer
  // of its own, on top
  const routeFacesMemo = useMemo(() => (route && route.length > 1 ? routeFaces(route) : []), [route]);

  // the floor, the fixtures, their stocking and the route as geometry — each
  // handed over when the data behind it changes, and never for a camera move.
  // The floor comes first: how big it is settles how the rest is chunked.
  // (The photos that have arrived go in through here too — useScenePhotos.)
  const layer = useCallback(
    (hand: (scene: GlScene) => void) => {
      if (!ready || !sceneRef.current) return;
      hand(sceneRef.current);
      requestDraw();
    },
    [ready, requestDraw, sceneRef]
  );
  useEffect(() => {
    layer((scene) => scene.setGround(ground, floor.width_m, floor.height_m));
  }, [layer, ground, floor]);
  useEffect(() => {
    layer((scene) => scene.setFixtures(fixtureFaces));
  }, [layer, fixtureFaces]);
  useEffect(() => {
    layer((scene) => scene.setStock(stockParts, photoUrls));
  }, [layer, stockParts, photoUrls]);
  useEffect(() => {
    layer((scene) => scene.setRoute(routeFacesMemo));
  }, [layer, routeFacesMemo]);

  // where every tappable item stands. The anchors do not depend on the
  // camera, so this is worked out when the items or the focus change — not on
  // every frame of a drag.
  const pins3d = useMemo<Pin3D[]>(() => {
    // every stocked product is tappable in 3D, not just the focused subset —
    // one hit target per facing level so the whole stack is clickable, not a
    // single point at its top. groupOnly facings stock the shelves but are
    // never tappable; groups view keeps targets for the groups' ONE pin each
    // (groupPin) plus the focused pins.
    const focusSet = focusPinIds?.length ? new Set(focusPinIds) : null;
    const isFocusPin = (id: string) => id === focusPinId || (focusSet?.has(id) ?? false);
    const allPins = stockPins.length ? stockPins : pins;
    const hitPins = allPins.filter((p) => {
      if (isFocusPin(p.location.id)) return true;
      const flags = locationFlags(p.location);
      if (flags.groupOnly) return false;
      return showItems || flags.groupPin;
    });
    // a focused group pin floats its GROUP's title (the shelf label) — the
    // shopper lands on the group, not on one item's name
    const groupTitleOf = (loc: { meta?: string }, fallbackEl?: MapElement): string | undefined => {
      let el = elements.find((e) => e.id === metaString(metaOf(loc), 'shelfId', ''));
      // seeded/legacy pins carry no meta.shelfId — fall back to the shelf the
      // pin renders against
      if (!el) el = fallbackEl;
      if (!el) return undefined;
      // the shelf's groupLabelHidden hides the group's map label in 3D too —
      // independent of the shelf's own labelHidden (the element panel toggle)
      if (groupNameHidden(el)) return undefined;
      return groupDisplayName(el) ?? undefined;
    };
    const targets: Pin3D[] = [];
    for (const p of hitPins) {
      const anchor = shelfAnchor({ x: p.location.x, y: p.location.y }, elements);
      const focused = p.location.id === focusPinId || (focusSet?.has(p.location.id) ?? false);
      const pinFlags = locationFlags(p.location);
      const base = {
        productId: p.location.product_id,
        locId: p.location.id,
        x: p.location.x,
        y: p.location.y,
        color: p.product.category_color || '#2f6f3e',
        focused,
      };
      if (!anchor) {
        targets.push({ ...base, label: p.location.id === focusPinId ? (pinFlags.groupPin ? groupTitleOf(p.location) ?? p.product.name : p.product.name) : undefined });
        continue;
      }
      const stand = shelfBoardZs(anchor.el);
      const itemH = shelfItemSize(anchor.el).h;
      // heavy floors: one hit target per pin (keeps hover loops + per-frame
      // projection proportionate); otherwise the whole stack is tappable
      const hitZs = heavy ? [stand[Math.floor(stand.length / 2)] ?? stand[0]!] : stand;
      hitZs.forEach((z, i) => {
        const last = i === hitZs.length - 1;
        targets.push({
          ...base,
          // label floats at the top of the stack only
          label: last && p.location.id === focusPinId
            ? (pinFlags.groupPin ? groupTitleOf(p.location, anchor.el) ?? p.product.name : p.product.name)
            : undefined,
          ax: anchor.x,
          ay: anchor.y,
          az: z + itemH / 2,
        });
      });
    }
    return targets;
  }, [stockPins, pins, focusPinId, focusPinIds, showItems, heavy, elements]);

  return { photoUrls, stockParts, pins3d, layer };
}
