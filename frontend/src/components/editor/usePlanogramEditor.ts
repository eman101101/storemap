/** The planogram editor's actions on the shelf being edited: moving, copying
 *  and removing a facing, arranging the whole shelf automatically, and the
 *  shelf's planogram options (length, row height, rows, default view — all
 *  planogram-only, never its footprint). */
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { EditorApi } from '../../localStore';
import { autoArranged, facingFootprints, findFreeFacingU, shelfLocalToWorld, worldToShelfLocal, type ShelfLayout } from '../../lib/shelfLayout';
import { locationFlags, metaOf, type Floor, type MapElement, type ProductLocation, metaNumber } from '../../types';
import type { ChangeElements, EditMode } from './shared';
import type { PinSave, PinStore } from './usePinStore';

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
  const { locations, setLocations, ownerOf, stampOwner, forgetOwner, promoteGroupPin, persistPinUpdate, schedulePinSaves } = pins;

  /** File a change to the edited shelf's planogram options (kept in its meta).
   *  B14: a slider's drag files it as a gesture (editor/useFieldEdit); a
   *  stepper's click, as one change. */
  const setShelfMeta = useCallback((patch: Record<string, unknown>, label: string, mode: EditMode = 'push') => {
    if (!shelfPreview) return;
    changeElements(
      floorElements.map((el) => (el.id === shelfPreview.id ? { ...el, meta: JSON.stringify({ ...metaOf(el), ...patch }) } : el)),
      mode,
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
    const facingW = metaNumber(m, 'w', 1);
    const level = metaNumber(m, 'shelf_level', 1);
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
      shelfLevel: metaNumber(m, 'shelf_level'),
      facingW: metaNumber(m, 'w'),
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

  /**
   * Arrange the shelf automatically, from the items on it (lib/shelfLayout:
   * autoArranged): every facing is put in its new place on the map, at once,
   * and saved with the queue the drags use. `layout` is the shelf's with
   * `fitRows` off — the facings at the widths they were given. `facings` are
   * the shelf's facings as they stand now — the ones in the store, plus any
   * just added whose rows the store has not handed back yet.
   * (B12)
   */
  const arrangeFacings = useCallback((layout: ShelfLayout, facings: ProductLocation[]) => {
    if (!shelfPreview || shelfPreview.shape !== 'rect') return 0;
    const r = shelfPreview.geom;
    const whole = autoArranged(layout);
    const byId = new Map(whole.slots.map((s) => [s.locationId, s] as const));
    const saves: PinSave[] = [];
    const moved = new Map<string, PinSave>();
    for (const loc of facings) {
      const s = byId.get(loc.id);
      if (!s) continue;
      const m = metaOf(loc);
      const p = shelfLocalToWorld(r, Math.min(r.w, Math.max(0, s.u * r.w)), r.h / 2);
      const save: PinSave = {
        productId: loc.product_id, locationId: loc.id, x: p.x, y: p.y, floorId: loc.floor_id,
        shelfId: ownerOf(loc) ?? shelfPreview.id,
        shelfLevel: s.level,
        facingW: metaNumber(m, 'w'),
        pinW: metaNumber(m, 'pinW'),
        pinH: metaNumber(m, 'pinH'),
      };
      saves.push(save);
      moved.set(loc.id, save);
    }
    // shown at once where it now stands; the saves go out together, a moment later
    setLocations((prev) =>
      prev.map((l) => {
        const to = moved.get(l.id);
        return to ? { ...l, x: to.x, y: to.y, meta: JSON.stringify({ ...metaOf(l), shelf_level: to.shelfLevel }) } : l;
      })
    );
    schedulePinSaves(saves);
    // a block that had to start a row of its own can take the shelf past its rows: it is given them
    if (whole.levels > layout.levels) setShelfMeta({ levels: Math.min(8, whole.levels) }, 'arrange the planogram');
    return saves.length;
  }, [shelfPreview, ownerOf, setLocations, schedulePinSaves, setShelfMeta]);

  /** Arrange the shelf as it stands. */
  const autoArrange = useCallback((layout: ShelfLayout) => arrangeFacings(layout, locations), [arrangeFacings, locations]);

  /** Planogram-only length (metres) — stored as a planogram option on the
   *  shelf's meta. The shelf's footprint on the map is never touched. */
  const resizeShelfArea = useCallback((w: number, mode?: EditMode) => {
    setShelfMeta({ planWidth: Math.min(60, Math.max(0.3, w)) }, 'set planogram length', mode);
  }, [setShelfMeta]);

  /** Drawn planogram row height (px) — one band height shared by every view
   *  mode, so toggling diagram/photos/image never resizes the drawing. */
  const setShelfRowH = useCallback((rowH: number, mode?: EditMode) => {
    setShelfMeta({ rowH: Math.min(200, Math.max(64, Math.round(rowH))) }, 'set planogram row height', mode);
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

  return { moveFacing, addFacingCopy, removeFacing, arrangeFacings, autoArrange, resizeShelfArea, setShelfRowH, changeShelfRows, setPlanogramView };
}

export type PlanogramEditor = ReturnType<typeof usePlanogramEditor>;
