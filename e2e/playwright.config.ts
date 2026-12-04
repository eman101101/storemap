import { defineConfig } from '@playwright/test';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 8901;
export const BASE = `http://127.0.0.1:${PORT}`;
/** The suite signs in by minting a session cookie with this secret (see journeys.spec.ts). */
export const SESSION_SECRET = 'e2e-secret';
export const DATA_DIR = path.join(ROOT, 'e2e', '.data');

/** Boot the real server (built SPA + real SQLite) for the suite. */
async function startServer() {
  let stderr = '';
  const proc = spawn('node', ['src/index.js'], {
    cwd: path.join(ROOT, 'backend'),
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR,
      SESSION_SECRET,
      NODE_ENV: 'test',
    },
    stdio: 'pipe',
  });
  // Surface the actual crash instead of a generic timeout (e.g. missing deps).
  proc.stderr.on('data', (d) => { stderr += d.toString(); });
  const base = BASE;
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited during startup (code ${proc.exitCode}):\n${stderr}`);
    try {
      await fetch(`${base}/api/health`);
      return { proc, base };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`server did not start within 15s:\n${stderr}`);
}

export default defineConfig({
  testDir: '.',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'html' : 'list',
  use: { baseURL: BASE },
  workers: 1,
});

export { startServer };
