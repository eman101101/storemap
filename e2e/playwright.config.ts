/**
 * Browser journeys against the real Worker. The suite boots it with Wrangler's
 * test harness (worker/test/harness.ts): the built SPA, a local D1 and a local
 * R2, behind the same wrangler.jsonc that is deployed. The harness listens on
 * a port of its own choosing, so journeys build every URL from `server.origin`.
 *
 * Needs the frontend and worker dependencies installed; npm test does the rest.
 *   npm ci --prefix ../worker && npm ci
 *   npm test            builds the SPA, then runs Playwright
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'html' : 'list',
  // One Worker, one database: every journey builds on the suite's store.
  workers: 1,
});
