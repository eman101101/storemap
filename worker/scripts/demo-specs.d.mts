/**
 * Types for scripts/demo-specs.mjs — the three example stores as specs, and
 * the ONE source of the example maps. Hand-written (the Worker's tsconfig has
 * no allowJs), and read by both the Worker's seeder (src/seed.ts, which binds
 * a spec's fields straight into the database) and the tests: grow it with a
 * spec. test/seed.test.ts checks that the fields it promises are really there.
 */
export interface NodeSpec {
  slug: string;
  name: string;
  address: string;
  description: string;
  hours: string;
  floorName: string;
  w: number;
  h: number;
  skuPrefix: string;
  skuPad?: number;
  /** Which layout version this spec is. Bump ONE example's version (in demo-specs.mjs) when its layout or SKU
   *  scheme changes: that store alone is rebuilt on the next boot (seed.ts). */
  layoutVersion?: number;
  elements: {
    type: string;
    shape: 'rect' | 'polygon' | 'point' | 'polyline';
    geometry: unknown;
    label: string;
    color?: string;
    meta?: string;
  }[];
  categories: { name: string; color: string; icon: string; items: string[] }[];
  products: { name: string; category: string; brand: string; price?: number; image?: string }[];
  locations: {
    product: number;
    x: number;
    y: number;
    level?: number;
    w?: number;
    pinW?: number;
    pinH?: number;
    groupOnly?: number;
    groupPin?: number;
  }[];
}

export const PHOTOS: Record<string, string>;
export function walmartSpec(): NodeSpec;
export function homeDepotSpec(): NodeSpec;
export function cornerStoreSpec(): NodeSpec;
export function stockEverything(spec: NodeSpec): number;
