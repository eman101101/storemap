import { config } from '../config.js';
import { verifyOidcToken } from '../lib/jwt.js';

/**
 * Hanko (hanko.io) sign-in. The <hanko-auth> widget in the browser finishes
 * its flow by writing a session JWT into a (JavaScript-readable) `hanko`
 * cookie; the client then POSTs here and this module verifies that token
 * against the tenant's JWKS and turns its claims into an app user.
 *
 * The token is RS256, and the email arrives nested: { address, is_verified }.
 * Hanko Cloud puts the bare WebAuthn RP ID in `aud` (e.g. "item.place", not
 * the full App URL) and omits `iss` unless the tenant configures one.
 */
const JWKS_PATH = '/.well-known/jwks.json';

export const hankoEnabled = () => Boolean(config.hanko.apiUrl);

/** The tenant's public signing keys. */
export function jwksUrl() {
  return `${config.hanko.apiUrl}${JWKS_PATH}`;
}

/**
 * Verify a Hanko session token and return the normalized identity.
 * Requires a verified primary email — accounts without one can't sign in.
 */
/** Hostname of a URL, tolerating scheme-less input. */
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
}

export async function identityFromToken(token) {
  const claims = await verifyOidcToken(token, {
    jwksUrl: jwksUrl(),
    issuer: [config.hanko.apiUrl, hostOf(config.hanko.apiUrl)],
    audience: [config.hanko.appUrl, hostOf(config.hanko.appUrl)],
    issuerOptional: true,
  });
  const emailAddr = String(claims.email?.address || '').toLowerCase();
  if (!claims.sub || !emailAddr || !claims.email.is_verified) {
    throw new Error('Hanko token carries no verified email');
  }
  const identity = {
    provider: 'hanko',
    sub: claims.sub,
    email: emailAddr,
    name: (claims.username || emailAddr.split('@')[0]).slice(0, 100),
    avatarUrl: '',
  };
  return identity;
}
