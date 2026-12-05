/** Byte/string helpers shared by the crypto and route layers. */
import { decodeBase64Url, encodeBase64Url } from 'hono/utils/encode';

export function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

export function fromUtf8(b: ArrayBuffer | Uint8Array): string {
  return new TextDecoder().decode(b);
}

/** base64url WITHOUT padding — the JWT encoding. */
export function toB64Url(bytes: Uint8Array): string {
  return encodeBase64Url(bytes).replace(/=+$/, '');
}

/**
 * Reads base64url, padded or not (and standard base64: the URL alphabet is
 * mapped back first). Padded before decoding so that a length that is one
 * short of a group is rejected rather than guessed at.
 */
export function fromB64Url(s: string): Uint8Array {
  let t = String(s || '');
  while (t.length % 4) t += '=';
  return decodeBase64Url(t);
}

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? utf8(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return toHex(new Uint8Array(digest));
}

export function randomToken(bytes = 24): string {
  return toB64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newId(): string {
  return crypto.randomUUID();
}

/** Constant-time comparison over equal-length-ish byte strings. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < b.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
