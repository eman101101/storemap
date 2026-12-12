import { describe, it, expect } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { signHs256, verifyHs256, decodeJwt } from '../src/crypto';
import { toB64Url, fromB64Url, timingSafeEqual, randomToken } from '../src/util';
import { validateElement, META_MAX } from '../src/validate';
import { parseCsv, toCsv, rowsFromCsv, MAX_CSV_ROWS } from '../src/csv';
import { slugify } from '../src/http';

describe('base64url', () => {
  it('round-trips bytes', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect([...fromB64Url(toB64Url(bytes))]).toEqual([...bytes]);
  });

  it('handles url-safe characters', () => {
    const s = '~~>?';
    const encoded = toB64Url(new TextEncoder().encode(s));
    expect(encoded).not.toMatch(/[+/=]/);
  });

  // Pinned: a session cookie signed by an earlier build must keep decoding,
  // and a new one must look exactly the same. These strings are what the
  // hand-rolled encoder produced before it moved onto hono/utils/encode.
  it('is byte-for-byte the encoding earlier builds used (unpadded, URL alphabet)', () => {
    const at = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 73 + 200 + n) & 255);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => toB64Url(at(n)))).toEqual([
      '', 'yQ', 'yhM', 'yxRd', 'zBVepw', 'zRZfqPE', 'zhdgqfI7', 'zxhhqvM8hQ', '0Bliq_Q9hs8',
    ]);
    expect(toB64Url(new Uint8Array(3).fill(255))).toBe('____'); // the bytes that become +// in standard base64
    expect(toB64Url(Uint8Array.from([0xfb, 0xef, 0xff, 0xab, 0xcd, 0xef, 0x01, 0xfe]))).toBe('--__q83vAf4');
    expect(toB64Url(Uint8Array.from({ length: 256 }, (_, i) => i))).toMatch(/^[A-Za-z0-9_-]{342}$/);
    // and it agrees with Node's own base64url at every length, padding class by padding class
    for (let n = 0; n <= 130; n++) {
      const bytes = new Uint8Array(randomBytes(n));
      expect(toB64Url(bytes), `length ${n}`).toBe(Buffer.from(bytes).toString('base64url'));
      expect([...fromB64Url(toB64Url(bytes))], `length ${n}`).toEqual([...bytes]);
    }
  });

  it('decodes padded and unpadded input in either alphabet, and refuses what is not base64', () => {
    const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    expect(hex(fromB64Url('AAECAwQ='))).toBe('0001020304'); // standard, padded
    expect(hex(fromB64Url('-_-_'))).toBe('fbffbf'); // url, unpadded
    expect(hex(fromB64Url('Af8'))).toBe('01ff'); // a length the forgiving decoder has to pad
    expect(hex(fromB64Url('Af8='))).toBe('01ff');
    expect(hex(fromB64Url(''))).toBe('');
    // one character past a group is not a length base64 has
    const outcome = (s: string) => {
      try {
        fromB64Url(s);
        return 'decoded';
      } catch (e) {
        return (e as Error).name;
      }
    };
    expect(outcome('a-b_c')).toBe('InvalidCharacterError');
    expect(outcome('a+b/c')).toBe('InvalidCharacterError');
    expect(outcome(' ')).toBe('InvalidCharacterError');
  });
});

describe('HS256 sessions', () => {
  it('signs and verifies', async () => {
    const token = await signHs256({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + 60 }, 'secret');
    const payload = await verifyHs256(token, 'secret');
    expect(payload.sub).toBe('u1');
  });

  // Pinned: cookies issued by earlier builds (in every browser that is signed
  // in right now) must keep verifying, and new ones must be identical in form.
  it('is the token earlier builds signed — in every padding class — and verifies those', async () => {
    const secret = 'unit-secret';
    const earlier = [
      // payload is 68 bytes: base64 needs one "=" of padding, which the token does not carry
      {
        payload: { sub: 'u1', sid: 'fixed-session', iat: 1700000000, exp: 4000000000 },
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSIsInNpZCI6ImZpeGVkLXNlc3Npb24iLCJpYXQiOjE3MDAwMDAwMDAsImV4cCI6NDAwMDAwMDAwMH0.bhmjA2IuulYkoow5sKWbDHOKLPktFVBQQpD4K5qrXdA',
      },
      // 117 bytes: no padding needed
      {
        payload: { sub: 'owner@example.com', sid: '6f1a2b3c-4d5e-4f60-8a7b-8c9d0e1f2a3b', iat: 1700000000, exp: 4000000000, note: 'x' },
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJvd25lckBleGFtcGxlLmNvbSIsInNpZCI6IjZmMWEyYjNjLTRkNWUtNGY2MC04YTdiLThjOWQwZTFmMmEzYiIsImlhdCI6MTcwMDAwMDAwMCwiZXhwIjo0MDAwMDAwMDAwLCJub3RlIjoieCJ9.3Cgj_G1Gr-mWU_zNQ9Os0ZkGhI6IFlfm6kjFA8-UVSA',
      },
      // 40 bytes: base64 needs two "=="
      {
        payload: { sub: 'u2', sid: 'sss', iat: 1, exp: 2 },
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MiIsInNpZCI6InNzcyIsImlhdCI6MSwiZXhwIjoyfQ.a1v2usd1SjisNPjqmjHWTkcj0Jbjd94gDZDt3iWjh7E',
      },
    ];
    for (const { payload, token } of earlier) {
      expect(await signHs256(payload, secret)).toBe(token);
      expect(await verifyHs256(token, secret)).toEqual(payload);
      // the signature is the HMAC-SHA256 of the signing input, as Node computes it
      const [header, body, signature] = token.split('.');
      expect(signature).toBe(createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url'));
      expect(token).not.toContain('='); // a JWT is unpadded
    }
  });

  it('rejects a wrong secret', async () => {
    const token = await signHs256({ sub: 'u1' }, 'secret');
    await expect(verifyHs256(token, 'other')).rejects.toThrow('bad signature');
  });

  it('rejects tampered signatures', async () => {
    const token = await signHs256({ sub: 'u1' }, 'secret');
    const parts = token.split('.');
    const sig = fromB64Url(parts[2]);
    sig[0] ^= 1;
    const tampered = `${parts[0]}.${parts[1]}.${toB64Url(sig)}`;
    await expect(verifyHs256(tampered, 'secret')).rejects.toThrow('bad signature');
  });

  it('decodes header and payload', async () => {
    const token = await signHs256({ sub: 'u2' }, 's');
    const { header, payload } = decodeJwt(token);
    expect(header.alg).toBe('HS256');
    expect(payload.sub).toBe('u2');
  });
});

describe('timingSafeEqual', () => {
  it('matches equal bytes and rejects different ones', () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});

describe('randomToken', () => {
  it('is url-safe and sized', () => {
    const t = randomToken(24);
    expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(t.length).toBeGreaterThan(20);
  });
});

describe('validateElement', () => {
  it('accepts a rect shelf and normalises rotation', () => {
    const row = validateElement({ type: 'shelf', shape: 'rect', geometry: { x: 1, y: 2, w: 3, h: 4, rot: 370 } });
    expect(row).not.toBeNull();
    expect(JSON.parse(row!.geometry)).toEqual({ x: 1, y: 2, w: 3, h: 4, rot: 10 });
  });

  it('rejects bad types and shapes', () => {
    expect(validateElement({ type: 'nope', shape: 'rect', geometry: { x: 1, y: 2, w: 3, h: 4 } })).toBeNull();
    expect(validateElement({ type: 'entrance', shape: 'rect', geometry: { x: 1, y: 2, w: 3, h: 4 } })).toBeNull();
    expect(validateElement({ type: 'shelf', shape: 'rect', geometry: { x: 1, y: 2, w: 0, h: 4 } })).toBeNull();
  });

  it('accepts polylines and points', () => {
    expect(validateElement({ type: 'aisle', shape: 'polyline', geometry: [[0, 0], [5, 0]] })).not.toBeNull();
    expect(validateElement({ type: 'poi', shape: 'point', geometry: { x: 1.5, y: 2.5 } })).not.toBeNull();
    expect(validateElement({ type: 'aisle', shape: 'polyline', geometry: [[0, 0]] })).toBeNull();
  });

  it('keeps string meta (the editor\'s form) and object meta', () => {
    // string meta used to be wiped
    const strRow = validateElement({ type: 'shelf', shape: 'rect', geometry: { x: 0, y: 0, w: 2, h: 0.55, rot: 0 }, meta: JSON.stringify({ locked: true, planWidth: 13.3 }) });
    expect(JSON.parse(strRow!.meta)).toEqual({ locked: true, planWidth: 13.3 });
    const objRow = validateElement({ type: 'shelf', shape: 'rect', geometry: { x: 0, y: 0, w: 1, h: 1, rot: 0 }, meta: { bays: 3 } });
    expect(JSON.parse(objRow!.meta)).toEqual({ bays: 3 });
    const junkRow = validateElement({ type: 'shelf', shape: 'rect', geometry: { x: 0, y: 0, w: 1, h: 1, rot: 0 }, meta: 'not-json' });
    expect(junkRow!.meta).toBe('{}');
  });

  it('keeps a meta whole up to the cap, and refuses the element past it — never a cut through the JSON', () => {
    const geometry = { x: 0, y: 0, w: 1, h: 1, rot: 0 };
    const padded = (n: number) => JSON.stringify({ note: 'x'.repeat(n) });
    // exactly at the cap is kept, whichever form it arrives in
    const atCap = padded(META_MAX - JSON.stringify({ note: '' }).length);
    expect(atCap).toHaveLength(META_MAX);
    expect(JSON.parse(validateElement({ type: 'shelf', shape: 'rect', geometry, meta: atCap })!.meta).note).toHaveLength(META_MAX - JSON.stringify({ note: '' }).length);
    expect(validateElement({ type: 'shelf', shape: 'rect', geometry, meta: JSON.parse(atCap) })).not.toBeNull();
    // one character more refuses the element — as object or as text — instead of storing what would read back as no meta
    expect(validateElement({ type: 'shelf', shape: 'rect', geometry, meta: padded(META_MAX) })).toBeNull();
    expect(validateElement({ type: 'shelf', shape: 'rect', geometry, meta: JSON.parse(padded(META_MAX)) })).toBeNull();
  });
});

describe('csv', () => {
  it('parses quoted fields', () => {
    const rows = parseCsv('name,price\n"Milk, 1L",2.50\nBread,1.00');
    expect(rows).toEqual([
      { name: 'Milk, 1L', price: '2.50' },
      { name: 'Bread', price: '1.00' },
    ]);
  });

  it('round-trips toCsv', () => {
    const csv = toCsv([{ a: '1', b: 'x,y' }, { a: '2', b: 'z' }]);
    expect(csv).toBe('a,b\r\n1,"x,y"\r\n2,z');
  });

  it('maps tolerant headers', () => {
    const rows = rowsFromCsv('Item Code,Product Name,Stock\nABC,Beans,10');
    expect(rows[0]).toMatchObject({ sku: 'ABC', name: 'Beans', quantity: 10 });
  });

  it('prefixes formula-looking cells on export (CSV injection)', () => {
    const csv = toCsv([{ a: '=SUM(A1:A2)', b: '+1', c: '-2', d: '@cmd', e: 'plain', f: 3 }]);
    expect(csv).toBe("a,b,c,d,e,f\r\n'=SUM(A1:A2),'+1,'-2,'@cmd,plain,3");
  });

  it('caps imports at MAX_CSV_ROWS with a clear error', () => {
    const lines = ['name'];
    for (let i = 0; i < MAX_CSV_ROWS; i++) lines.push(`p${i}`);
    expect(() => parseCsv(lines.join('\n'))).toThrow(/capped at 5000 rows/);
    // exactly at the cap (header + 4999 data rows) still parses
    expect(parseCsv(['name', ...Array.from({ length: MAX_CSV_ROWS - 1 }, (_, i) => `p${i}`)].join('\n'))).toHaveLength(
      MAX_CSV_ROWS - 1
    );
  });
});

describe('locationJson', () => {
  it('exposes meta.shelfId as a top-level field', async () => {
    const { locationJson } = await import('../src/routes/catalog');
    expect(locationJson({ id: 'l1', meta: '{"shelfId":"s1"}' })).toEqual({
      id: 'l1',
      meta: '{"shelfId":"s1"}',
      shelfId: 's1',
    });
    expect(locationJson({ id: 'l2', meta: '{}' }).shelfId).toBeNull();
    expect(locationJson({ id: 'l3', meta: 'not json' }).shelfId).toBeNull();
  });
});

describe('pinMetaJson', () => {
  // Field names are pinned: the editor and the planogram read exactly these.
  it('persists shelf owner, planogram placement and pin size', async () => {
    const { pinMetaJson } = await import('../src/routes/catalog');
    expect(JSON.parse(pinMetaJson({ shelfId: 's1', shelfLevel: 2, facingW: 0.4, pinW: 0.8, pinH: 0.3 }))).toEqual({
      shelfId: 's1', shelf_level: 2, w: 0.4, pinW: 0.8, pinH: 0.3,
    });
  });
  it('omits unset fields and clamps pin sizes', async () => {
    const { pinMetaJson } = await import('../src/routes/catalog');
    expect(pinMetaJson({})).toBe('{}');
    // a group pin's length may span a shelf run (40 m); its height stays a marker
    expect(JSON.parse(pinMetaJson({ pinW: 99, pinH: 0.001 }))).toEqual({ pinW: 40, pinH: 0.05 });
    expect(JSON.parse(pinMetaJson({ pinW: 12.5, pinH: 0.3 }))).toEqual({ pinW: 12.5, pinH: 0.3 });
  });
  it("stores a facing photo's quarter-turn (imgRot) snapped to 90°, and 0 explicitly so a turn can be undone", async () => {
    const { pinMetaJson } = await import('../src/routes/catalog');
    expect(JSON.parse(pinMetaJson({ imgRot: 95 }))).toEqual({ imgRot: 90 });
    expect(JSON.parse(pinMetaJson({ imgRot: -90 }))).toEqual({ imgRot: 270 });
    expect(JSON.parse(pinMetaJson({ imgRot: 450 }))).toEqual({ imgRot: 90 });
    expect(JSON.parse(pinMetaJson({ imgRot: 0 }))).toEqual({ imgRot: 0 });
    // the pin's own rotation on the map (`rot`) is not this field
    expect(pinMetaJson({})).toBe('{}');
  });
});

describe('slugify', () => {
  // Pinned exactly (combining marks become dashes): store links must never
  // change.
  it('slugs names and falls back', () => {
    expect(slugify('Café Bäckerei & More')).toBe('cafe-ba-ckerei-more');
    expect(slugify('')).toBe('store');
  });
});

describe('R2 circuit breaker', () => {
  it('trips only past the budget', async () => {
    const { budgetExceeded } = await import('../src/storage');
    expect(budgetExceeded(24_999, 25_000)).toBe(false);
    expect(budgetExceeded(25_000, 25_000)).toBe(false);
    expect(budgetExceeded(25_001, 25_000)).toBe(true);
  });

  it('placeholder is an SVG response', async () => {
    const { mediaPlaceholder } = await import('../src/storage');
    const res = mediaPlaceholder();
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await res.text()).toContain('daily media budget reached');
  });
});

describe('team role capabilities', () => {
  it('gives Layout the map but not the catalogue — and Stock the other way round', async () => {
    const { canEditMap, canEditCatalog, ROLES } = await import('../src/members');
    for (const role of ['owner', 'manager', 'layout']) expect(canEditMap(role), `${role} draws the map`).toBe(true);
    for (const role of ['stock', 'viewer']) expect(canEditMap(role), `${role} cannot draw`).toBe(false);
    for (const role of ['owner', 'manager', 'stock']) expect(canEditCatalog(role), `${role} edits the catalog`).toBe(true);
    for (const role of ['layout', 'viewer']) expect(canEditCatalog(role), `${role} cannot edit the catalog`).toBe(false);
    expect(ROLES.layout).toBeGreaterThan(ROLES.stock);
    expect(ROLES.manager).toBeGreaterThan(ROLES.layout);
  });
});
