/** The editor's pins (product locations): which shelf owns each one, the
 *  group's one map pin, and the saves that keep the pins and the server in
 *  step. Ownership is the user's own pinning — a shelf can never pick up items
 *  just by being moved around. */
import { useCallback, useRef, useState } from 'react';
import type { EditorApi } from '../../localStore';
import type { Floor, MapElement, ProductLocation } from '../../types';
import { locationFlags, metaOf } from '../../types';
import type { WorldPt } from '../../lib/geometry';

/** One queued pin save: `locationId` set means "move this pin", unset means "a new pin". */
export interface PinSave {
  productId: string;
  locationId?: string;
  x: number;
  y: number;
  floorId: string;
  shelfId?: string;
  shelfLevel?: number;
  facingW?: number;
  pinW?: number;
  pinH?: number;
  imgRot?: number;
}

/** The fields of a pin one edit can change (see persistPinUpdate). */
export interface PinPatch {
  x?: number;
  y?: number;
  shelfLevel?: number;
  facingW?: number;
  pinW?: number;
  pinH?: number;
  /** the photo's quarter-turn — sent only with its own edit (0 is a real turn) */
  imgRot?: number;
}

/** Which rect shelf contains this point (rotation aware, a little tolerance)?
 *  A point inside two overlapping shelves belongs to the first one drawn. */
export function shelfIdAtPoint(pt: WorldPt, els: MapElement[]): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  for (const el of els) {
    if (el.type !== 'shelf' || el.shape !== 'rect') continue;
    const r = el.geom;
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    const a = (-r.rot * Math.PI) / 180;
    const lx = r.w / 2 + (pt.x - cx) * Math.cos(a) - (pt.y - cy) * Math.sin(a);
    const ly = r.h / 2 + (pt.x - cx) * Math.sin(a) + (pt.y - cy) * Math.cos(a);
    if (lx < -0.25 || lx > r.w + 0.25 || ly < -0.25 || ly > r.h + 0.25) continue;
    // how far outside the shelf the point is (0 inside): an inside point beats a near one
    const d = Math.max(-Math.min(lx, r.w - lx), -Math.min(ly, r.h - ly), 0);
    if (d < bestD) {
      bestD = d;
      best = el.id;
    }
  }
  return best;
}

export function usePinStore({ apix, floor, floorElements }: {
  apix: EditorApi;
  floor: Floor | null;
  floorElements: MapElement[];
}) {
  const [locations, setLocations] = useState<ProductLocation[]>([]);
  // Pin→shelf association: a pin belongs to the shelf the USER put it on
  // (derived once at load, re-stamped only by explicit pin placement/drag).
  // Shelf moves follow owned pins and can NEVER change membership.
  const shelfOwner = useRef<Map<string, string | null>>(new Map());

  /** The shelf this pin belongs to right now (null: a free pin). */
  const ownerOf = useCallback((loc: ProductLocation): string | null => shelfOwner.current.get(loc.id) ?? null, []);
  const stampOwner = useCallback((locationId: string, shelfId: string | null) => {
    shelfOwner.current.set(locationId, shelfId);
  }, []);
  const forgetOwner = useCallback((locationId: string) => {
    shelfOwner.current.delete(locationId);
  }, []);

  /** Derive owners for the given locations: the persisted association (the
   *  user's own pinning — top-level `shelfId`, falling back to `meta.shelfId`)
   *  wins; only gaps fall back to where the pin sits. */
  const deriveOwners = useCallback((locs: ProductLocation[], els: MapElement[]) => {
    const byFloor = new Map<string, MapElement[]>();
    const ids = new Set(els.map((e) => e.id));
    for (const el of els) {
      const list = byFloor.get(el.floor_id) ?? [];
      list.push(el);
      byFloor.set(el.floor_id, list);
    }
    for (const l of locs) {
      let stamped: string | null =
        typeof l.shelfId === 'string' && ids.has(l.shelfId) ? l.shelfId : null;
      if (!stamped) {
        const persisted = metaOf(l).shelfId;
        stamped = typeof persisted === 'string' && ids.has(persisted) ? persisted : null;
      }
      shelfOwner.current.set(l.id, stamped ?? shelfIdAtPoint({ x: l.x, y: l.y }, byFloor.get(l.floor_id) ?? []));
    }
  }, []);

  /** The shelf a pin's row says it belongs to — top-level `shelfId`, then
   *  `meta.shelfId` — and where nothing is persisted, the live map's answer. */
  const metaOwnerOf = useCallback((l: ProductLocation): string | null => {
    if (typeof l.shelfId === 'string') return l.shelfId;
    const persisted = metaOf(l).shelfId;
    return typeof persisted === 'string' ? persisted : ownerOf(l);
  }, [ownerOf]);

  /** Does this shelf already carry its group's ONE map pin (a groupPin
   *  facing)? Anything placed after it must be planogram-only. */
  const shelfHasGroupPin = useCallback(
    (shelfId: string): boolean =>
      !!floor && locations.some((l) => l.floor_id === floor.id && ownerOf(l) === shelfId && locationFlags(l).groupPin),
    [floor, locations, ownerOf]
  );

  /** A group keeps exactly one map pin: when its groupPin facing goes away
   *  (facing removed, product deleted) the shelf's first remaining facing is
   *  promoted in its place — same bar size, so the pin doesn't jump. */
  const promoteGroupPin = useCallback((pinLoc: ProductLocation) => {
    const shelfId = ownerOf(pinLoc) ?? metaOwnerOf(pinLoc);
    if (!shelfId) return;
    const heir = locations.find((l) =>
      l.id !== pinLoc.id && l.floor_id === pinLoc.floor_id && ownerOf(l) === shelfId && !locationFlags(l).groupPin
    );
    if (!heir) return; // the group died with its last item
    const m = metaOf(pinLoc);
    apix.setProductLocation(heir.product_id, {
      floor_id: heir.floor_id, locationId: heir.id, x: heir.x, y: heir.y, shelfId,
      groupPin: true, groupOnly: false,
      pinW: typeof m.pinW === 'number' ? m.pinW : 3,
      pinH: typeof m.pinH === 'number' ? m.pinH : 0.3,
    })
      .then(({ location }) => setLocations((prev) => prev.map((l) => (l.id === location.id ? location : l))))
      .catch(() => { /* surface via save state */ });
  }, [locations, apix, metaOwnerOf, ownerOf]);

  /** The product modal inserts a plain facing — settle its group role after:
   *  the shelf's first facing becomes the group pin, later ones are
   *  planogram-only. (One extra API call, only when flags are missing.) */
  const settleGroupFlags = useCallback((loc: ProductLocation, shelfId: string | null) => {
    if (!shelfId) return;
    const isGroupPin = !shelfHasGroupPin(shelfId);
    apix.setProductLocation(loc.product_id, {
      floor_id: loc.floor_id, locationId: loc.id, x: loc.x, y: loc.y, shelfId,
      ...(isGroupPin
        ? { groupPin: true, groupOnly: false, pinW: 3, pinH: 0.3 }
        : { groupOnly: true, groupPin: false }),
    })
      .then(({ location: updated }) =>
        setLocations((prev) => prev.map((l) => (l.id === updated.id ? updated : l))))
      .catch(() => { /* keep the plain facing; a re-edit settles it */ });
  }, [apix, shelfHasGroupPin]);

  const pendingPinSaves = useRef<PinSave[]>([]);
  const pinSaveTimer = useRef<number | null>(null);

  /** Queue pin-position saves (debounced, mirroring the elements autosave).
   *  A pin queued again before the flush goes out once, at its latest spot. */
  const schedulePinSaves = useCallback((saves: PinSave[]) => {
    if (!saves.length) return;
    pendingPinSaves.current = [
      ...pendingPinSaves.current.filter((s) => !saves.some((n) => (n.locationId ?? n.productId) === (s.locationId ?? s.productId))),
      ...saves,
    ];
    if (pinSaveTimer.current) window.clearTimeout(pinSaveTimer.current);
    pinSaveTimer.current = window.setTimeout(() => {
      for (const s of pendingPinSaves.current) {
        apix.setProductLocation(s.productId, { floor_id: s.floorId, locationId: s.locationId, x: s.x, y: s.y, shelfId: s.shelfId, shelfLevel: s.shelfLevel, facingW: s.facingW, pinW: s.pinW, pinH: s.pinH, imgRot: s.imgRot })
          .catch(() => { /* keep the optimistic position */ });
      }
      pendingPinSaves.current = [];
    }, 700);
  }, [apix]);

  /** Build a pin save that MOVES the existing pin (locationId) and carries its
   *  planogram placement forward — the server rebuilds meta from the fields we
   *  send, so a save without them would erase shelf_level / facing width and
   *  a save without locationId would INSERT a duplicate pin. */
  const pinSaveFrom = useCallback(
    (loc: ProductLocation, x: number, y: number, shelfId?: string): PinSave => {
      const m = metaOf(loc);
      return {
        productId: loc.product_id,
        locationId: loc.id,
        x, y,
        floorId: loc.floor_id,
        shelfId: shelfId ?? ownerOf(loc) ?? metaOwnerOf(loc) ?? undefined,
        ...(typeof m.shelf_level === 'number' ? { shelfLevel: m.shelf_level } : {}),
        ...(typeof m.w === 'number' ? { facingW: m.w } : {}),
        ...(typeof m.pinW === 'number' ? { pinW: m.pinW } : {}),
        ...(typeof m.pinH === 'number' ? { pinH: m.pinH } : {}),
      };
    },
    [ownerOf, metaOwnerOf]
  );

  /** Drag a product pin: local during the gesture, one API upsert on release.
   *  Dropping it on a DIFFERENT group re-homes it silently — moving items
   *  between groups is this per-item drag, never a bulk shelf merge. */
  const movePin = useCallback((locationId: string, productId: string, x: number, y: number, commit: boolean) => {
    setLocations((prev) => prev.map((l) => (l.id === locationId ? { ...l, x, y } : l)));
    if (!commit) return;
    if (!floor) return;
    const cur = locations.find((l) => l.id === locationId);
    const toShelfId = shelfIdAtPoint({ x, y }, floorElements);
    stampOwner(locationId, toShelfId);
    // the server rebuilds meta from the fields we send — carry the pin's
    // planogram placement + size forward so a drag doesn't erase them
    const m = cur ? metaOf(cur) : {};
    apix.setProductLocation(productId, {
      floor_id: floor.id, locationId, x, y, shelfId: toShelfId ?? undefined,
      ...(typeof m.shelf_level === 'number' ? { shelfLevel: m.shelf_level } : {}),
      ...(typeof m.w === 'number' ? { facingW: m.w } : {}),
      ...(typeof m.pinW === 'number' ? { pinW: m.pinW } : {}),
      ...(typeof m.pinH === 'number' ? { pinH: m.pinH } : {}),
    })
      .then(({ location }) => setLocations((prev) => prev.map((l) => (l.id === locationId ? location : l))))
      .catch(() => { /* keep the optimistic position; the badge shows save state */ });
  }, [apix, floor, floorElements, locations, stampOwner]);

  /** Resize a pin's on-map marker (metres) — optimistic + debounced save. */
  const setPinSize = useCallback((loc: ProductLocation, pinW: number, pinH: number) => {
    const m = metaOf(loc);
    setLocations((prev) => prev.map((l) => (l.id === loc.id ? { ...l, meta: JSON.stringify({ ...m, pinW, pinH }) } : l)));
    schedulePinSaves([{
      productId: loc.product_id, locationId: loc.id, x: loc.x, y: loc.y, floorId: loc.floor_id,
      shelfId: ownerOf(loc) ?? undefined,
      ...(typeof m.shelf_level === 'number' ? { shelfLevel: m.shelf_level } : {}),
      ...(typeof m.w === 'number' ? { facingW: m.w } : {}),
      pinW, pinH,
    }]);
  }, [schedulePinSaves, ownerOf]);

  /** One-shot pin save: optimistic state, then the API (moves this exact pin). */
  const persistPinUpdate = useCallback((loc: ProductLocation, patch: PinPatch) => {
    const meta = metaOf(loc);
    const shelfLevel = patch.shelfLevel ?? (typeof meta.shelf_level === 'number' ? meta.shelf_level : undefined);
    const facingW = patch.facingW ?? (typeof meta.w === 'number' ? meta.w : undefined);
    const pinW = patch.pinW ?? (typeof meta.pinW === 'number' ? meta.pinW : undefined);
    const pinH = patch.pinH ?? (typeof meta.pinH === 'number' ? meta.pinH : undefined);
    setLocations((prev) =>
      prev.map((l) => {
        if (l.id !== loc.id) return l;
        if (patch.shelfLevel !== undefined) meta.shelf_level = patch.shelfLevel;
        if (patch.facingW !== undefined) meta.w = patch.facingW;
        if (patch.pinW !== undefined) meta.pinW = patch.pinW;
        if (patch.pinH !== undefined) meta.pinH = patch.pinH;
        // sent only with its own edit (0 is a real turn): the server merges
        if (patch.imgRot !== undefined) meta.imgRot = patch.imgRot;
        return { ...l, x: patch.x ?? l.x, y: patch.y ?? l.y, meta: JSON.stringify(meta) };
      })
    );
    apix.setProductLocation(loc.product_id, {
      floor_id: loc.floor_id, locationId: loc.id, x: patch.x ?? loc.x, y: patch.y ?? loc.y,
      shelfId: ownerOf(loc) ?? undefined,
      ...(shelfLevel !== undefined ? { shelfLevel } : {}),
      ...(facingW !== undefined ? { facingW } : {}),
      ...(pinW !== undefined ? { pinW } : {}),
      ...(pinH !== undefined ? { pinH } : {}),
      ...(patch.imgRot !== undefined ? { imgRot: patch.imgRot } : {}),
    }).catch(() => { /* keep the optimistic state */ });
  }, [apix, ownerOf]);

  return {
    locations, setLocations,
    ownerOf, stampOwner, forgetOwner, deriveOwners, metaOwnerOf,
    shelfHasGroupPin, promoteGroupPin, settleGroupFlags,
    schedulePinSaves, pinSaveFrom,
    movePin, setPinSize, persistPinUpdate,
  };
}

export type PinStore = ReturnType<typeof usePinStore>;
