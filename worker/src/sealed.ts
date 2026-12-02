/** Sealed-box credential storage on the Worker (port of backend/src/lib/sealed.js).
 *  AES-256-GCM via WebCrypto. The key is CREDENTIALS_KEY (32 bytes, base64)
 *  or, when unset, generated once into app_settings (D1) — so every isolate
 *  opens the same box. A sealed value is "v1:<iv>:<ciphertext>", base64. */
import type { Env } from './config';
import { first, run } from './db';

const KEY_ROW = 'credentials_key';

const b64 = (buf: Uint8Array) => {
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let cached: Promise<CryptoKey> | null = null;

async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = (await first(env, 'SELECT value FROM app_settings WHERE key = ?', key)) as { value: string } | null;
  return row?.value ?? null;
}
async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await run(env, 'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

async function key(env: Env): Promise<CryptoKey> {
  if (cached) return cached;
  cached = (async () => {
    const fromEnv = env.CREDENTIALS_KEY ? unb64(env.CREDENTIALS_KEY) : null;
    let raw: Uint8Array;
    if (fromEnv && fromEnv.length === 32) {
      raw = fromEnv;
    } else {
      let stored = await getSetting(env, KEY_ROW);
      if (!stored) {
        // generate once; a concurrent isolate may win the race — its value is re-read
        const fresh = crypto.getRandomValues(new Uint8Array(32));
        await setSetting(env, KEY_ROW, b64(fresh));
        stored = (await getSetting(env, KEY_ROW)) ?? b64(fresh);
      }
      raw = unb64(stored);
    }
    return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  })();
  try {
    return await cached;
  } catch (err) {
    cached = null;
    throw err;
  }
}

export async function seal(env: Env, plain: string): Promise<string> {
  const k = await key(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(plain));
  return `v1:${b64(iv)}:${b64(new Uint8Array(ct))}`;
}

export async function open(env: Env, sealed: string): Promise<string> {
  const [v, ivB64, ctB64] = String(sealed).split(':');
  if (v !== 'v1' || !ivB64 || !ctB64) throw new Error('not a sealed value');
  const k = await key(env);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) as BufferSource }, k, unb64(ctB64) as BufferSource);
  return new TextDecoder().decode(pt);
}

/** Tests only: forget the cached key so the next seal/open derives a new one
 *  (in production the key never changes within an isolate). */
export function __resetKeyForTests(): void {
  cached = null;
}
