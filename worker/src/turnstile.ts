/**
 * Cloudflare Turnstile server-side check (port of backend/src/lib/turnstile.js).
 * Unconfigured (no secret) → passes: reports then rely on the signed-in
 * account requirement alone, so a self-host needs no third party.
 */
import type { Env } from './config';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** fetch seam: tests inject a stub so no network is touched. */
let fetchImpl: typeof fetch = fetch;
export function setTurnstileFetch(fn: typeof fetch) {
  fetchImpl = fn;
}

export function turnstileConfigured(env: Env): boolean {
  return Boolean(env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY);
}

/** Verify a widget token. Resolves to { ok, reason } — never throws. */
export async function verifyTurnstile(env: Env, token: unknown, remoteIp?: string): Promise<{ ok: boolean; reason: string }> {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) return { ok: true, reason: 'not-configured' };
  if (typeof token !== 'string' || !token || token.length > 2048) return { ok: false, reason: 'missing-token' };
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    const res = await fetchImpl(SITEVERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return { ok: false, reason: `siteverify-${res.status}` };
    const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
    if (data.success !== true) return { ok: false, reason: (data['error-codes'] ?? ['rejected']).join(',') };
    return { ok: true, reason: 'ok' };
  } catch (err) {
    return { ok: false, reason: `siteverify-error: ${(err as Error).message}` };
  }
}
