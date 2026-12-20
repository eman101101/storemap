/** Placing products: the Add-item-group tool (a named group that fills a
 *  shelf, or one new item), creating a group, and dropping an existing
 *  product onto a shelf. A group keeps ONE map pin — its first facing; every
 *  other facing is planogram-only and never draws as a pin. */
import { FEATURES } from '../../lib/features';
import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import type { EditorApi, LocalSession } from '../../localStore';
import { GROUP_FACING_W, groupPrice } from '../../lib/itemGroups';
import { facingFootprints, findFreeFacingU, shelfLocalToWorld } from '../../lib/shelfLayout';
import type { WorldPt } from '../../lib/geometry';
import { metaOf, type Category, type Floor, type MapElement, type Product, type ProductLocation, type Store, metaNumber } from '../../types';
import type { GroupItemDraft } from '../GroupCreatorModal';
import type { EditorTool } from '../MapCanvas';
import type { ChangeElements } from './shared';
import { shelfIdAtPoint, type PinStore } from './usePinStore';

export function useProductPlacement({
  apix, session, tryMode, store, floor, floorElements, products, categories, setProducts,
  changeElements, setTool, selectPin, pins,
}: {
  apix: EditorApi;
  /** the no-account sandbox, when the editor runs in it */
  session?: LocalSession;
  tryMode: boolean;
  store: Store | null;
  floor: Floor | null;
  floorElements: MapElement[];
  products: Product[];
  categories: Category[];
  setProducts: Dispatch<SetStateAction<Product[]>>;
  changeElements: ChangeElements;
  setTool: (t: EditorTool) => void;
  /** show a product's pin in the panel */
  selectPin: (productId: string) => void;
  pins: PinStore;
}) {
  /** the product the Add-item tool drops on the next click (null: the mode decides) */
  const [placeProductId, setPlaceProductId] = useState<string | null>(null);
  /** products waiting to be placed one after another */
  const [pinQueue, setPinQueue] = useState<string[]>([]);
  // create-from-map flow: the spot (and its shelf) the product form should pin
  // into once the item is saved
  const [newItemAt, setNewItemAt] = useState<{ x: number; y: number; shelfId?: string } | null>(null);
  /** Add-item-group tool: fill a shelf with a named group, or place one item */
  const [addMode, setAddMode] = useState<'group' | 'single'>('group');
  /** shelf whose group creator is open (Add-item-group tool) */
  const [groupCreatorFor, setGroupCreatorFor] = useState<string | null>(null);
  /** transient map hint (e.g. "Pick a shelf — the group is added to it") */
  const [hintFlash, setHintFlash] = useState<string | null>(null);

  /** Show a transient hint over the map (Add-item-group guidance). */
  const flashHint = useCallback((text: string) => {
    setHintFlash(text);
    window.setTimeout(() => setHintFlash((cur) => (cur === text ? null : cur)), 2600);
  }, []);

  const { locations, setLocations, ownerOf, stampOwner, shelfHasGroupPin } = pins;

  // targetShelfId comes from hovering a group while placing (MapCanvas);
  // otherwise the click point decides via geometric containment.
  const placeProduct = useCallback(async (p: WorldPt, targetShelfId?: string | null) => {
    if (!floor) return;
    // Add-item tool with nothing pre-selected: GROUP mode fills the hovered
    // shelf with a named group of items; SINGLE mode creates one item. An
    // item doesn't NEED a shelf — clicking empty space places a free pin and
    // never auto-creates a shelf area.
    if (!placeProductId) {
      const shelfId = targetShelfId ?? shelfIdAtPoint(p, floorElements) ?? undefined;
      if (addMode === 'group') {
        if (!shelfId) {
          flashHint('Pick a shelf — the group is added to it');
          return;
        }
        setGroupCreatorFor(shelfId);
        return;
      }
      setNewItemAt({ x: p.x, y: p.y, shelfId });
      setTool('select');
      return;
    }
    const shelfId = targetShelfId ?? shelfIdAtPoint(p, floorElements);
    if (tryMode) session?.logAction('pin product');
    try {
      // re-placing an item MOVES its existing pin (products can hold several
      // facings — the planogram's Add copy makes new ones). A NEW facing on a
      // shelf takes its group role: the shelf's first facing is its group pin,
      // later ones are planogram-only; free pins (no shelf) stay plain.
      const existing = locations.find((l) => l.product_id === placeProductId && l.floor_id === floor.id);
      const isGroupPin = !existing && !!shelfId && !shelfHasGroupPin(shelfId);
      const { location } = await apix.setProductLocation(placeProductId, {
        floor_id: floor.id, x: p.x, y: p.y, locationId: existing?.id, shelfId: shelfId ?? undefined,
        ...(shelfId ? (isGroupPin ? { groupPin: true, pinW: 3, pinH: 0.3 } : { groupOnly: true }) : {}),
      });
      stampOwner(location.id, shelfId);
      // the moved pin replaces its old row (the server answers with the same
      // id — left in, it stayed on the map as a second pin until reload); a
      // brand-new facing simply joins the product's others
      setLocations((prev) => [...prev.filter((l) => l.id !== existing?.id && l.id !== location.id), location]);
    } catch {
      /* surface via save state */
    }
    // B9: pin-queue mode keeps going until the queue is empty
    const rest = pinQueue.filter((id) => id !== placeProductId);
    setPinQueue(rest);
    if (rest.length) {
      setPlaceProductId(rest[0]);
      return; // stay in product tool for the next item
    }
    setPlaceProductId(null);
    setTool('select');
  }, [floor, placeProductId, floorElements, addMode, flashHint, tryMode, session, locations, shelfHasGroupPin, apix, stampOwner, setLocations, pinQueue, setTool]);

  /** Create a group on a shelf: reuse store products picked from the
   *  catalogue, create brand-new ones, then place ONE facing per item on the
   *  bottom row (first free spot, flowing left to right). Facings are never
   *  mass-stocked here — more copies are added one by one from the planogram
   *  editor (＋ Add item / ＋ Add copy). The group's name becomes the shelf's
   *  label. */
  const createGroupOnShelf = useCallback(async (shelf: MapElement, name: string, items: GroupItemDraft[]) => {
    if (!floor || !store || shelf.shape !== 'rect' || !items.length) return;
    const r = shelf.geom;
    const smeta = metaOf(shelf);
    const facingW = metaNumber(smeta, 'facing', GROUP_FACING_W);
    if (tryMode) session?.logAction('add item group');
    setGroupCreatorFor(null);
    setTool('select');
    // 1) catalogue picks join as-is; brand-new drafts become products
    //    (chunked so a big group doesn't hammer the API)
    const group: Product[] = [];
    const fresh: GroupItemDraft[] = [];
    for (const it of items) {
      const existing = it.productId ? products.find((p) => p.id === it.productId) : null;
      if (existing) group.push(existing);
      else fresh.push(it);
    }
    const created: Product[] = [];
    for (let i = 0; i < fresh.length; i += 6) {
      const made = await Promise.all(fresh.slice(i, i + 6).map(async (it, k) => {
        // A14: while prices are off for now a new item is given none — the demo price waits with them
      const price = !FEATURES.price ? null : it.price !== '' && Number.isFinite(Number(it.price)) ? Number(it.price) : groupPrice(it.name, i + k);
        try {
          const { product } = await apix.addProduct(store.id, {
            name: it.name,
            category_id: it.category_id,
            price,
            image_url: '',
            image_crop_url: '',
          });
          return product;
        } catch {
          return null; // surface via save state; keep filling with the rest
        }
      }));
      for (const p of made) if (p) created.push(p);
    }
    group.push(...created);
    if (!group.length) return;
    const catById = new Map(categories.map((c) => [c.id, c]));
    const withCat: Product[] = group.map((p) => ({
      ...p,
      category_name: p.category_name ?? catById.get(p.category_id ?? '')?.name,
      category_color: p.category_color ?? catById.get(p.category_id ?? '')?.color,
    }));
    setProducts((prev) => [...prev, ...created.filter((p) => !prev.some((q) => q.id === p.id))]);
    // 2) one facing per item — bottom row, first free spot left to right
    const placed = facingFootprints(r, locations.filter((l) => l.floor_id === floor.id && ownerOf(l) === shelf.id), facingW)
      .map(({ u, w }) => ({ u, w }));
    const spots: number[] = [];
    for (let k = 0; k < withCat.length; k++) {
      const nearU = k === 0 ? 0 : Math.min(1, spots[k - 1] + facingW / r.w);
      const u = findFreeFacingU(placed, nearU, facingW / r.w);
      placed.push({ u, w: facingW / r.w });
      spots.push(u);
    }
    // 3) place the facings — the FIRST facing doubles as the group's ONE map
    //    pin (titled with the shelf's label, drawn as a bar spanning the
    //    group's plan length); every following facing is planogram-only
    //    (groupOnly) and never draws as a pin. This is the same shape the
    //    demo seed writes: 1 groupPin + groupOnly facings per group.
    const facings: ProductLocation[] = [];
    for (let i = 0; i < spots.length; i += 6) {
      const made = await Promise.all(spots.slice(i, i + 6).map(async (u, k) => {
        const product = withCat[i + k];
        const pt = shelfLocalToWorld(r, u * r.w, r.h / 2);
        const isGroupPin = i + k === 0;
        try {
          const { location } = await apix.setProductLocation(product.id, {
            floor_id: floor.id, x: pt.x, y: pt.y, shelfId: shelf.id,
            shelfLevel: isGroupPin ? 2 : 1, facingW,
            ...(isGroupPin ? { groupPin: true, pinW: 3, pinH: 0.3 } : { groupOnly: true }),
          });
          stampOwner(location.id, shelf.id);
          return location;
        } catch {
          return null;
        }
      }));
      for (const l of made) if (l) facings.push(l);
    }
    setLocations((prev) => [...prev, ...facings]);
    // 4) the shelf takes the group: a starting planogram length (3.00 m), the
    //    group's own display name (meta.groupName — defined separately from
    //    the label, so renaming one later never renames the other) and the
    //    label itself when it had none of its own. ONE edit: changeElements
    //    applies one snapshot per call, so three edits built from the same
    //    snapshot used to leave only the last standing.
    const shown = name.slice(0, 80);
    changeElements(
      floorElements.map((el) =>
        el.id === shelf.id
          ? { ...el, label: name !== shelf.label ? shown : el.label, meta: JSON.stringify({ ...smeta, planWidth: 3, groupName: shown }) }
          : el
      ),
      'push',
      'name group'
    );
    flashHint(`Added ${facings.length} item${facings.length === 1 ? '' : 's'} to “${name}” — the group shows as one pin; stock more from the planogram`);
  }, [floor, store, tryMode, session, setTool, products, apix, categories, setProducts, locations, ownerOf, floorElements, setLocations, stampOwner, changeElements, flashHint]);

  /** Place an existing store product onto this shelf: first FREE spot on the
   *  bottom row, shelf-default facing width. */
  const addExistingToShelf = useCallback((productId: string, shelf: MapElement, keepSelection = false) => {
    if (!floor || shelf.shape !== 'rect') return;
    const r = shelf.geom;
    const smeta = metaOf(shelf);
    const facingW = metaNumber(smeta, 'facing', 1);
    const placed = facingFootprints(
      r, locations.filter((l) => l.floor_id === floor.id && ownerOf(l) === shelf.id), facingW
    ).filter((p) => p.level === 1);
    const u = findFreeFacingU(placed, 0.5, facingW / r.w);
    const p = shelfLocalToWorld(r, u * r.w, r.h / 2);
    // the group's ONE pin: the shelf's first facing becomes it, everything
    // after is a planogram-only facing (items never draw as pins)
    const isGroupPin = !shelfHasGroupPin(shelf.id);
    apix.setProductLocation(productId, {
      floor_id: floor.id, x: p.x, y: p.y, shelfId: shelf.id,
      shelfLevel: isGroupPin ? 2 : 1, facingW,
      ...(isGroupPin ? { groupPin: true, pinW: 3, pinH: 0.3 } : { groupOnly: true }),
    })
      .then(({ location }) => {
        setLocations((prev) => [...prev, location]);
        stampOwner(location.id, shelf.id);
        // B18: from the group panel the group stays in hand — the item joined it — where the planogram's own
        // picking goes on to select what was added
        if (!keepSelection) selectPin(productId);
      })
      .catch(() => { /* surface via save state */ });
  }, [floor, locations, ownerOf, shelfHasGroupPin, apix, setLocations, stampOwner, selectPin]);

  /** Place several store products on this shelf at once — a whole category, say
   *  — for the planogram to be arranged from once they are on it. Each goes
   *  somewhere along the shelf, out of everyone's way: the spots are
   *  provisional. The first facing on a shelf with no pin is the group's ONE
   *  map pin, as ever. Answers the facings that were made. */
  const addManyToShelf = useCallback(async (productIds: string[], shelf: MapElement): Promise<ProductLocation[]> => {
    if (!floor || shelf.shape !== 'rect' || !productIds.length) return [];
    const r = shelf.geom;
    const facingW = metaNumber(metaOf(shelf), 'facing', 1);
    if (tryMode) session?.logAction('add items to shelf');
    const shelfId = shelf.id;
    const pinExists = shelfHasGroupPin(shelfId);
    const made: ProductLocation[] = [];
    for (let i = 0; i < productIds.length; i += 6) {
      const batch = await Promise.all(productIds.slice(i, i + 6).map(async (productId, k) => {
        const pt = shelfLocalToWorld(r, ((i + k + 0.5) / productIds.length) * r.w, r.h / 2);
        const isGroupPin = !pinExists && i + k === 0;
        try {
          const { location } = await apix.setProductLocation(productId, {
            floor_id: floor.id, x: pt.x, y: pt.y, shelfId, shelfLevel: 1, facingW,
            ...(isGroupPin ? { groupPin: true, pinW: 3, pinH: 0.3 } : { groupOnly: true }),
          });
          return location;
        } catch {
          return null; // surface via save state; keep going with the rest
        }
      }));
      for (const l of batch) if (l) made.push(l);
    }
    setLocations((prev) => [...prev, ...made]);
    for (const l of made) stampOwner(l.id, shelfId);
    return made;
  }, [floor, tryMode, session, apix, shelfHasGroupPin, setLocations, stampOwner]);

  /** Create-a-new-product flow anchored at the shelf's centre. */
  const openNewItemFor = useCallback((shelf: MapElement) => {
    if (shelf.shape !== 'rect' || !floor) return;
    const r = shelf.geom;
    const p = shelfLocalToWorld(r, r.w * 0.5, r.h / 2);
    setNewItemAt({ x: p.x, y: p.y, shelfId: shelf.id });
  }, [floor]);

  return {
    placeProductId, setPlaceProductId, pinQueue, setPinQueue,
    newItemAt, setNewItemAt, addMode, setAddMode, groupCreatorFor, setGroupCreatorFor, hintFlash,
    placeProduct, createGroupOnShelf, addExistingToShelf, addManyToShelf, openNewItemFor, flashHint,
  };
}

export type ProductPlacement = ReturnType<typeof useProductPlacement>;
