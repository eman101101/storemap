/** The planogram editor's actions on the shelf being edited: moving, copying
 *  and removing a facing, and the shelf's planogram options (length, row
 *  height, rows, default view — all planogram-only, never its footprint). */
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { EditorApi } from '../../localStore';
import { facingFootprints, findFreeFacingU, shelfLocalToWorld, worldToShelfLocal } from '../../lib/shelfLayout';
import { locationFlags, metaOf, type Floor, type MapElement } from '../../types';
import type { ChangeElements } from './shared';
import type { PinStore } from './usePinStore';

export function usePlanogramEditor({
  apix, floor, floorElements, changeElements, shelfPreview, pins, selectedPinProductId, setSelectedPinProductId,
}: {
  apix: EditorApi;
  floor: Floor | null;
  floorElements: MapElement[];
  changeElements: ChangeElements;
  /** the shelf open in the planogram editor */
  shelfPreview: MapElement | null;
  pins: PinStore;
  selectedPinProductId: string | null;
  setSelectedPinProductId: Dispatch<SetStateAction<string | null>>;
}) {
  const { locations, setLocations, ownerOf, stampOwner, forgetOwner, promoteGroupPin, persistPinUpdate } = pins;

  /** File a change to the edited shelf's planogram options (kept in its meta). */
  const setShelfMeta = useCallback((patch: Record<string, unknown>, label: string) => {
    if (!shelfPreview) return;
    changeElements(
      floorElements.map((el) => (el.id === shelfPreview.id ? { ...el, meta: JSON.stringify({ ...metaOf(el), ...patch }) } : el)),
      'push',
      label
    );
  }, [changeElements, floorElements, shelfPreview]);

  /** Drag commit: place the facing at along-shelf fraction u, row `level`. */
  const moveFacing = useCallback((locationId: string, u: number, level: number) => {
    const loc = locations.find((l) => l.id === locationId);
    if (!loc || !shelfPreview || shelfPreview.shape !== 'rect') return;
    const r = shelfPreview.geom;
    const local = { x: Math.min(r.w, Math.max(0, u * r.w)), y: r.h / 2 };
    const p = shelfLocalToWorld(r, local.x, local.y);
    persistPinUpdate(loc, { x: p.x, y: p.y, shelfLevel: level });
  }, [locations, shelfPreview, persistPinUpdate]);

  /** Duplicate a facing: same product, first FREE spot beside the original on
   *  the same row — copies used to stack exactly on top of each other and
   *  look like they vanished behind the facing they overlapped. */
  const addFacingCopy = useCallback((locationId: string) => {
    const loc = locations.find((l) => l.id === locationId);
    if (!loc || !shelfPreview || !floor || shelfPreview.shape !== 'rect') return;
    const r = shelfPreview.geom;
    const m = metaOf(loc);
    const facingW = typeof m.w === 'number' ? m.w : 1;
    const level = typeof m.shelf_level === 'number' ? m.shelf_level : 1;
    const shelfId = ownerOf(loc) ?? shelfPreview.id;
    const curU = worldToShelfLocal(r, loc).x / r.w;
    // occupied spots on this row: every facing owned by this shelf, the
    // original included — left out, a copy of the row's only facing lands
    // exactly on top of it
    const others = locations.filter((l) => l.id !== loc.id && l.floor_id === floor.id && ownerOf(l) === shelfId);
    const placed = facingFootprints(r, [...others, loc]).filter((p) => p.level === level);
    const u = findFreeFacingU(placed, curU, facingW / r.w);
    const p = shelfLocalToWorld(r, u * r.w, r.h / 2);
    apix.setProductLocation(loc.product_id, {
      floor_id: floor.id, x: p.x, y: p.y, shelfId,
      ...(typeof m.shelf_level === 'number' ? { shelfLevel: m.shelf_level } : {}),
      ...(typeof m.w === 'number' ? { facingW: m.w } : {}),
      groupOnly: true, // copies are extra planogram facings — never pins
    })
      .then(({ location }) => {
        setLocations((prev) => [...prev, location]);
        stampOwner(location.id, shelfId);
      })
      .catch(() => { /* surface via save state */ });
  }, [locations, shelfPreview, floor, ownerOf, apix, setLocations, stampOwner]);

  const removeFacing = useCallback((locationId: string) => {
    const loc = locations.find((l) => l.id === locationId) ?? null;
    apix.deleteLocation(locationId).catch(() => { /* keep locally on failure */ });
    setLocations((prev) => prev.filter((l) => l.id !== locationId));
    forgetOwner(locationId);
    // a group must keep exactly ONE pin: if this facing was its groupPin,
    // promote the shelf's first remaining facing in its place
    if (loc && locationFlags(loc).groupPin) promoteGroupPin(loc);
    if (selectedPinProductId) {
      const stillHasPin = locations.some((l) => l.product_id === selectedPinProductId && l.id !== locationId);
      if (!stillHasPin) setSelectedPinProductId(null);
    }
  }, [locations, apix, setLocations, forgetOwner, promoteGroupPin, selectedPinProductId, setSelectedPinProductId]);

  /** Planogram-only length (metres) — stored as a planogram option on the
   *  shelf's meta. The shelf's footprint on the map is never touched. */
  const resizeShelfArea = useCallback((w: number) => {
    setShelfMeta({ planWidth: Math.min(60, Math.max(0.3, w)) }, 'set planogram length');
  }, [setShelfMeta]);

  /** Drawn planogram row height (px) — one band height shared by every view
   *  mode, so toggling diagram/photos/image never resizes the drawing. */
  const setShelfRowH = useCallback((rowH: number) => {
    setShelfMeta({ rowH: Math.min(200, Math.max(64, Math.round(rowH))) }, 'set planogram row height');
  }, [setShelfMeta]);

  const changeShelfRows = useCallback((levels: number) => {
    setShelfMeta({ levels: Math.min(8, Math.max(1, Math.round(levels))) }, 'set shelf rows');
  }, [setShelfMeta]);

  /** The shelf's default planogram view (diagram / photos / image tiles) —
   *  stored in meta like the other planogram options; shoppers see it as
   *  their starting view but can still toggle for their session. */
  const setPlanogramView = useCallback((view: 'diagram' | 'photos' | 'images') => {
    setShelfMeta({ planogramView: view }, 'set planogram view');
  }, [setShelfMeta]);

  return { moveFacing, addFacingCopy, removeFacing, resizeShelfArea, setShelfRowH, changeShelfRows, setPlanogramView };
}

export type PlanogramEditor = ReturnType<typeof usePlanogramEditor>;
