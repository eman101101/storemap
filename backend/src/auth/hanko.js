import { config } from '../config.js';
import { verifyOidcToken } from '../lib/jwt.js';

/**
 * Hanko (hanko.io) sign-in. The <hanko-auth> widget in the browser finishes
 * its flow by writing a session JWT into a (JavaScript-readable) `hanko`
 * cookie; the client then POSTs here and this module verifies that token
 * against the tenant's JWKS and turns its claims into an app user.
 *
 * The token is RS256. `aud` is the Hanko App URL (an array in the token), and
 * the email arrives nested: { address, is_verified }.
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
export async function identityFromToken(token) {
  const claims = await verifyOidcToken(token, {
    jwksUrl: jwksUrl(),
    issuer: config.hanko.apiUrl,
    audience: config.hanko.appUrl,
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
