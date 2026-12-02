/**
 * Cloudflare Turnstile server-side check: the browser widget produces a
 * single-use token; the server swaps it for a verdict at Cloudflare's
 * siteverify endpoint. The secret never reaches the client.
 *
 * Unconfigured (no secret) → `verify()` passes: reports then rely on the
 * signed-in account requirement alone, so a self-host needs no third party.
 */
import { config } from '../config.js';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** fetch seam: tests inject a stub so no network is touched. */
let fetchImpl = globalThis.fetch;
export function setTurnstileFetch(fn) {
  fetchImpl = fn;
}

export function turnstileConfigured() {
  return Boolean(config.turnstile.secretKey && config.turnstile.siteKey);
}

/**
 * Verify a widget token. Resolves to { ok, reason } — never throws, so a
 * Turnstile outage is a plain refusal rather than a 500.
 */
export async function verifyTurnstile(token, remoteIp) {
  if (!config.turnstile.secretKey) return { ok: true, reason: 'not-configured' };
  if (typeof token !== 'string' || !token || token.length > 2048) return { ok: false, reason: 'missing-token' };
  try {
    const body = new URLSearchParams({ secret: config.turnstile.secretKey, response: token });
    if (remoteIp) body.set('remoteip', remoteIp);
    const res = await fetchImpl(SITEVERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return { ok: false, reason: `siteverify-${res.status}` };
    const data = await res.json();
    if (data.success !== true) return { ok: false, reason: (data['error-codes'] ?? ['rejected']).join(',') };
    return { ok: true, reason: 'ok' };
  } catch (err) {
    return { ok: false, reason: `siteverify-error: ${err.message}` };
  }
}
