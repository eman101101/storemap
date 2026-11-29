import type { Hanko } from '@teamhanko/hanko-elements';

/**
 * The Hanko SDK instance, set once the sign-in widget loads. Kept here — in a
 * module that does NOT import the widget — so logout can end the Hanko session
 * without pulling ~165 kB of widget code into the main bundle. (The `import
 * type` is erased at build time.)
 */
let hankoInstance: Hanko | null = null;

export function setHankoInstance(h: Hanko | null) {
  hankoInstance = h;
}

/** End the Hanko session, so the widget doesn't silently re-sign-in. */
export async function logoutHanko() {
  try {
    await hankoInstance?.logout();
  } catch {
    /* no Hanko session (or signed out elsewhere) — nothing to end */
  }
}
