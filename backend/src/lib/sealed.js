/**
 * Sealed-box storage for integration credentials (a Shopify access token,
 * for one). AES-256-GCM via WebCrypto — the same code runs on Node and the
 * Worker. The key comes from CREDENTIALS_KEY (32 bytes, base64) or, when
 * that is unset, is generated once and kept in app_settings, so a self-host
 * works with zero setup and the key survives restarts.
 *
 * A sealed value is "v1:<iv base64>:<ciphertext base64>" — versioned so the
 * scheme can change without orphaning stored tokens.
 */
const KEYS_TABLE = 'app_settings';
const KEY_ROW = 'credentials_key';

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}
function unb64(s) {
  return new Uint8Array(Buffer.from(s, 'base64'));
}

let cached = null; // Promise<CryptoKey> per process / isolate

/** A getter/setter pair over app_settings, supplied by each engine. */
export function createSecretBox({ getSetting, setSetting, envKey }) {
  async function deriveKey() {
    if (cached) return cached;
    cached = (async () => {
      let raw = envKey ? unb64(envKey) : null;
      if (!raw || raw.length !== 32) {
        let stored = await getSetting(KEY_ROW);
        if (!stored) {
          // generate once; a concurrent isolate may win the race — re-read
          const fresh = crypto.getRandomValues(new Uint8Array(32));
          await setSetting(KEY_ROW, b64(fresh));
          stored = (await getSetting(KEY_ROW)) ?? b64(fresh);
        }
        raw = unb64(stored);
      }
      return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    })();
    try {
      return await cached;
    } catch (err) {
      cached = null; // let a later call retry
      throw err;
    }
  }

  return {
    /** Seal a string. */
    async seal(plain) {
      const key = await deriveKey();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
      return `v1:${b64(iv)}:${b64(ct)}`;
    },
    /** Open a sealed string. Throws on a wrong key or tampering. */
    async open(sealed) {
      const [v, ivB64, ctB64] = String(sealed).split(':');
      if (v !== 'v1' || !ivB64 || !ctB64) throw new Error('not a sealed value');
      const key = await deriveKey();
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, key, unb64(ctB64));
      return new TextDecoder().decode(pt);
    },
  };
}
