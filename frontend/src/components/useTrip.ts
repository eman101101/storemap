/**
 * The shopper's trip: the stops in the order they were added, and what the
 * trip comes to once it is routed — every leg routed, the stops put in the
 * order that walks least (lib/navgrid's computeTrip), and each leg put into
 * words for the panel.
 *
 * Which pin a stop is at is decided before a stop is added (the item's group
 * pin, or the place the server said a catalogue item faces): the trip only
 * keeps them and routes them.
 */
import { useCallback, useMemo, useState } from 'react';
import type { Floor, MapElement, Product, ProductLocation } from '../types';
import { computeTrip, type NavGrid, type TourStop } from '../lib/navgrid';
import type { WorldPt } from '../lib/geometry';

/** One stop of a trip: the item, and the pin the shopper is sent to for it. */
export interface TripStop {
  product: Product;
  loc: ProductLocation;
}

/** One leg of a routed trip, as the panel says it. */
export interface TripLeg {
  productId: string;
  /** the item the leg leads to */
  to: string;
  /** how far and which way: "12 m southeast past Aisle 3" */
  text: string;
}

/** What computeTrip returns: the legs in walking order, their total, and the stops as walked. */
export type TripTour = { legs: WorldPt[][]; totalM: number; order: TourStop[] };

export interface TripResult {
  tour: TripTour;
  legs: TripLeg[];
}

/** A trip of the stops on `floor`, routed over that floor's fixtures (`elements` of it) and nav grid. */
export function useTrip({ floor, elements, navGrid }: { floor: Floor | null; elements: MapElement[]; navGrid: NavGrid | null }) {
  const [stops, setStops] = useState<TripStop[]>([]);

  /** A further stop. An item already on the trip is not added twice. */
  const add = useCallback((product: Product, loc: ProductLocation) => {
    setStops((t) => (t.some((x) => x.product.id === product.id) ? t : [...t, { product, loc }]));
  }, []);
  /** Take a stop off. */
  const remove = useCallback((productId: string) => {
    setStops((t) => t.filter((x) => x.product.id !== productId));
  }, []);
  const clear = useCallback(() => setStops([]), []);

  // ---- route every leg, order stops greedily, describe turns ----
  const result = useMemo<TripResult | null>(() => {
    if (!floor || stops.length < 1) return null;
    const tourStops: TourStop[] = stops
      .filter((t) => t.loc.floor_id === floor.id)
      .map((t) => ({ productId: t.product.id, name: t.product.name, point: { x: t.loc.x, y: t.loc.y } }));
    if (!tourStops.length) return null;
    const tour = computeTrip(floor, elements.filter((e) => e.floor_id === floor.id), tourStops, {}, navGrid ?? undefined);
    if (!tour) return null;
    // wayfinding text per leg: compass word + distance + nearest shelf label
    const legs = tour.legs.map((leg, i) => {
      const a = leg[0];
      const b = leg[leg.length - 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.round(Math.hypot(dx, dy));
      // the compass as the map draws it: north is up the screen, east is right.
      // The angle is counted from east, going round by the north (up the
      // screen, where y falls), as atan2(-dy, dx) counts it.
      const dirs = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east'];
      const ang = Math.atan2(-dy, dx);
      const word = dirs[Math.round(((ang / Math.PI) * 4 + 8)) % 8];
      const mid = leg[Math.floor(leg.length / 2)];
      let near = '';
      let nd = 6;
      for (const el of elements) {
        if (el.type !== 'shelf' || !el.label) continue;
        const r = el.geom as { x: number; y: number; w?: number; h?: number };
        const cx = r.x + (r.w ?? 0) / 2;
        const cy = r.y + (r.h ?? 0) / 2;
        const d = Math.hypot(cx - mid.x, cy - mid.y);
        if (d < nd) {
          nd = d;
          near = el.label.split('·')[0].trim();
        }
      }
      return {
        productId: tour.order[i].productId,
        to: tour.order[i].name,
        text: `${dist > 0 ? dist + ' m ' : ''}${word}${near ? ` past ${near}` : ''}`,
      };
    });
    return { tour, legs };
  }, [floor, stops, elements, navGrid]);
  /** Every leg's points, as one line — what the map draws the trip as. */
  const line = useMemo(() => (result ? result.tour.legs.flat() : null), [result]);

  return { stops, add, remove, clear, result, line };
}
