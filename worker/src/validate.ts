/** Input validation for API payloads. */

export function str(v: unknown, { max = 500, allowEmpty = true } = {}): string | null | undefined {
  if (v === undefined || v === null) return allowEmpty ? '' : null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!allowEmpty && !s) return undefined;
  return s.slice(0, max);
}

export function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/* ---- Field schemas: one per resource, read by its POST and its PATCH alike.
 * A PATCH is the partial of the schema — only the fields it sent are read. ---- */

/** Text: trimmed, then capped at `max` characters; "" when sent null or blank. */
interface TextField {
  text: { max: number };
}
/**
 * A number: anything Number() reads, as before, within [min, max] when given.
 * `nullable`: null or "" clears the field to null (what a PATCH means by it).
 */
interface NumberField {
  number: { min?: number; max?: number; nullable?: boolean };
}
export type FieldRule = TextField | NumberField;
export type FieldSchema = Record<string, FieldRule>;

/** What a rule reads: text is a string, a number is one — or null, when the rule lets it be cleared. */
type ValueOf<R extends FieldRule> = R extends TextField ? string : number | null;

/**
 * The fields of a schema that a request carries, as they will be stored. A
 * field the request did not send is absent. `undefined` marks one that was
 * sent but is not acceptable — text that is no string, a number that is none
 * or out of range — for the caller to refuse (see invalidField).
 */
export type FieldValues<S extends FieldSchema> = { [K in keyof S]?: ValueOf<S[K]> | undefined };

export function readFields<S extends FieldSchema>(schema: S, body: unknown): FieldValues<S> {
  const out: Record<string, unknown> = {};
  if (!body || typeof body !== 'object') return out as FieldValues<S>;
  for (const [field, rule] of Object.entries(schema) as [string, FieldRule][]) {
    const raw = (body as Record<string, unknown>)[field];
    if (raw === undefined) continue;
    if ('text' in rule) {
      out[field] = str(raw, { max: rule.text.max });
      continue;
    }
    const { min, max, nullable } = rule.number;
    if (nullable && (raw === null || raw === '')) {
      out[field] = null;
      continue;
    }
    const n = num(raw);
    out[field] = n !== undefined && (min === undefined || n >= min) && (max === undefined || n <= max) ? n : undefined;
  }
  return out as FieldValues<S>;
}

/** The first field of what readFields() returned that the request got wrong, or null. */
export function invalidField(fields: Readonly<Record<string, unknown>>): string | null {
  for (const [field, value] of Object.entries(fields)) if (value === undefined) return field;
  return null;
}

/** A free-text value a caller sent, coerced the way it always was: anything but undefined becomes a string. */
export function sentText(v: unknown): string | undefined {
  return v === undefined ? undefined : String(v);
}

/** What kind of place a map is — mirrored in frontend/src/lib/vocab.ts. */
export const STORE_KINDS = new Set(['store', 'warehouse', 'library', 'office', 'pharmacy', 'facility']);

/** A store's details. `logo_url` only arrives after creation (PATCH). */
export const STORE_FIELDS = {
  name: { text: { max: 100 } },
  address: { text: { max: 300 } },
  description: { text: { max: 1000 } },
  phone: { text: { max: 40 } },
  website: { text: { max: 300 } },
  hours: { text: { max: 300 } },
  logo_url: { text: { max: 400 } },
} as const satisfies FieldSchema;

/** A product. `category_id` is looked up, not read: it must be a category of the caller's. */
export const PRODUCT_FIELDS = {
  name: { text: { max: 200 } },
  brand: { text: { max: 100 } },
  sku: { text: { max: 60 } },
  barcode: { text: { max: 60 } },
  description: { text: { max: 1000 } },
  image_url: { text: { max: 400 } },
  price: { number: { min: 0, nullable: true } },
  // what the shop pays for one, as it comes packed from the supplier
  cost_price: { number: { min: 0, nullable: true } },
  // units to a pack as it is ordered: 12 to a case of bottles, 1 for a loose loaf
  pack_size: { number: { min: 0, nullable: true } },
  // the supplier's own code for the item — what its order form and invoices use
  supplier_code: { text: { max: 60 } },
} as const satisfies FieldSchema;

/** A category. `color` is a hex value, checked where it is read. */
export const CATEGORY_FIELDS = {
  name: { text: { max: 60 } },
  icon: { text: { max: 16 } },
} as const satisfies FieldSchema;

/** A floor: 1–500 m on a side, however it comes in. `background_url` only arrives by PATCH. */
export const FLOOR_FIELDS = {
  name: { text: { max: 80 } },
  width_m: { number: { min: 1, max: 500 } },
  height_m: { number: { min: 1, max: 500 } },
  level: { number: {} },
  background_url: { text: { max: 400 } },
} as const satisfies FieldSchema;

export const ELEMENT_TYPES = new Set(['wall', 'shelf', 'aisle', 'zone', 'entrance', 'exit', 'poi']);
const TYPE_TO_SHAPE: Record<string, string[]> = {
  wall: ['rect', 'polyline', 'polygon'],
  shelf: ['rect', 'polygon'],
  aisle: ['polyline', 'rect'],
  zone: ['rect', 'polygon'],
  entrance: ['point'],
  exit: ['point'],
  poi: ['point'],
};
const HEX = /^#[0-9a-fA-F]{6}$/;

export interface ElementRow {
  id: string | undefined;
  type: string;
  shape: string;
  geometry: string;
  label: string;
  color: string;
  meta: string;
  z_index: number;
}

const finite = (n: unknown): n is number => Number.isFinite(n);

/** The most characters an element's meta may take. A fixture's is a few hundred (its height, its planogram's options, a name); more than this is a fault or a paste, not a fixture. */
export const META_MAX = 2000;

/** Validate one map element payload; returns a normalised row, or null when it cannot be kept — an unknown type or shape, a geometry that makes no sense, a meta over META_MAX. */
export function validateElement(input: unknown): ElementRow | null {
  if (!input || typeof input !== 'object') return null;
  const data = input as Record<string, unknown>;
  const { type, shape } = data;
  if (typeof type !== 'string' || !ELEMENT_TYPES.has(type)) return null;
  if (typeof shape !== 'string' || !TYPE_TO_SHAPE[type].includes(shape)) return null;
  let geo: unknown = data.geometry;
  if (typeof geo === 'string') {
    try {
      geo = JSON.parse(geo);
    } catch {
      return null;
    }
  }
  if (!geo || typeof geo !== 'object') return null;
  if (shape === 'rect') {
    const { x, y, w, h, rot } = geo as Record<string, unknown>;
    if (!(finite(x) && finite(y) && finite(w) && finite(h)) || w <= 0 || h <= 0) return null;
    geo = { x, y, w, h, rot: finite(rot) ? ((rot % 360) + 360) % 360 : 0 };
  } else if (shape === 'point') {
    const { x, y } = geo as Record<string, unknown>;
    if (!finite(x) || !finite(y)) return null;
    geo = { x, y };
  } else {
    if (!Array.isArray(geo) || geo.length < 2) return null;
    if (geo.length > 200) return null;
    if (!geo.every((p: unknown) => Array.isArray(p) && (p as unknown[]).length === 2 && (p as unknown[]).every(Number.isFinite)))
      return null;
    geo = geo.map((p: number[]) => [+p[0].toFixed(3), +p[1].toFixed(3)]);
  }
  const color = typeof data.color === 'string' && HEX.test(data.color) ? data.color : '';
  // meta arrives as a JSON object or a JSON string (the editor sends the
  // string form) — text that is not JSON stays '{}'
  let meta = '{}';
  if (data.meta && typeof data.meta === 'object') meta = JSON.stringify(data.meta);
  else if (typeof data.meta === 'string' && data.meta) {
    try {
      const parsed = JSON.parse(data.meta);
      if (parsed && typeof parsed === 'object') meta = JSON.stringify(parsed);
    } catch {
      meta = '{}';
    }
  }
  // It is kept whole or the element is refused. It used to be cut at the cap,
  // through the middle of the JSON: what was stored then read back as no meta
  // at all, and the fixture lost every option it had, silently.
  if (meta.length > META_MAX) return null;
  return {
    id: typeof data.id === 'string' && data.id.length <= 64 ? data.id : undefined,
    type,
    shape,
    geometry: JSON.stringify(geo),
    label: str(data.label, { max: 80 }) ?? '',
    color,
    meta,
    z_index: finite(data.z_index) ? Math.trunc(data.z_index) : 0,
  };
}
