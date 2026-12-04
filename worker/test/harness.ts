/**
 * The real Worker, running locally for tests. Wrangler's test harness boots
 * workerd with this repo's wrangler.jsonc — a local D1, a local R2 and the
 * built SPA as static assets — and hands back the bindings, so tests can seed
 * a row the way a sign-in would. Used by the Worker's own integration tests
 * (test/integration/) and by the Playwright suite in e2e/.
 *
 * Build the SPA first (`npm run build --prefix frontend`): the Worker serves
 * frontend/dist, and that is what the harness binds.
 */
// @ts-expect-error — Node's module types are not in the worker's tsconfig; tests run under Node
import { createRequire } from 'node:module';
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
// @ts-expect-error — Node's url types are not in the worker's tsconfig; tests run under Node
import { fileURLToPath } from 'node:url';
import type { Env } from '../src/config';
import { upsertUser, issueSessionToken, type UserRow } from '../src/session';

const WORKER = fileURLToPath(new URL('../', (import.meta as { url: string }).url)); // worker/ — this file is in worker/test/
const ROOT = path.resolve(WORKER, '..');
// wrangler is the Worker package's own dev dependency; resolve it from there
const wrangler = createRequire(path.join(WORKER, 'package.json'))('wrangler') as any;

/** A fresh database takes this as its session secret, so tests can sign in. */
export const SESSION_SECRET = 'harness-session-secret';

export interface HarnessWorker {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  scheduled(options: { cron: string; scheduledTime: Date }): Promise<unknown>;
  getEnv(): Promise<Env>;
}
export interface WranglerHarness {
  listen(): Promise<{ url: URL }>;
  fetch(input: string, init?: RequestInit): Promise<Response>;
  getWorker(name?: string): HarnessWorker;
  getLogs(): unknown[];
  close(): Promise<void>;
}

/** A signed-in account, with request helpers that carry its cookie. */
export interface SignedIn {
  user: UserRow;
  token: string;
  cookie: string;
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  json(pathname: string, init?: RequestInit): Promise<any>;
}

export interface TestServer {
  /** The running Worker's origin, e.g. http://127.0.0.1:53187 — a browser can use it directly. */
  origin: string;
  /** The real bindings (D1, R2) once the Worker has booted. */
  env: Env;
  worker: HarnessWorker;
  /** A request to the Worker over real HTTP. Relative paths resolve against `origin`. */
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  /** The same, parsed as JSON. */
  json(pathname: string, init?: RequestInit): Promise<any>;
  /** Create an account and sign it in — no sign-in route is needed for a test. */
  signIn(email: string, name?: string): Promise<SignedIn>;
  close(): Promise<void>;
}

export async function startServer(vars: Record<string, string> = {}): Promise<TestServer> {
  if (!fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'index.html'))) {
    throw new Error('Build the SPA first (npm run build --prefix frontend): the Worker serves frontend/dist');
  }
  if (!fs.existsSync(path.join(WORKER, 'node_modules', 'wrangler'))) {
    throw new Error('Install the Worker dependencies first (npm ci --prefix worker): the harness is Wrangler');
  }
  // The config as deployed, minus anything that reaches outside this machine.
  const config = wrangler.unstable_readConfig({ config: path.join(ROOT, 'wrangler.jsonc') }, { hideWarnings: true });
  config.d1_databases = (config.d1_databases || []).filter((d: { remote?: boolean }) => !d.remote);

  const server: WranglerHarness = wrangler.createTestHarness({
    root: ROOT,
    workers: [{
      config,
      vars: {
        SESSION_SECRET,
        SEED_DEMO: 'false', // the example stores take a minute to build; tests make their own
        PUBLIC_BASE_URL: '', // the request origin, as in a browser
        ...vars,
      },
    }],
  });
  const { url } = await server.listen();
  const origin = url.origin;

  // The first request boots the Worker: migrations, the session secret.
  await server.fetch('/api/health');
  const worker = server.getWorker();
  const env = (await worker.getEnv()) as Env;

  const withCookie = (cookie: string) => {
    const fetch = (pathname: string, init: RequestInit = {}) =>
      server.fetch(pathname, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), cookie } });
    return { fetch, json: async (pathname: string, init: RequestInit = {}) => (await fetch(pathname, init)).json() };
  };

  return {
    origin,
    env,
    worker,
    fetch: (pathname, init) => server.fetch(pathname, init),
    json: async (pathname, init) => (await server.fetch(pathname, init)).json(),
    async signIn(email, name = email.split('@')[0]) {
      const user = await upsertUser(env, { provider: 'dev', sub: email, email, name, avatarUrl: '' });
      const token = await issueSessionToken(env, SESSION_SECRET, user.id);
      return { user, token, cookie: `st_session=${token}`, ...withCookie(`st_session=${token}`) };
    },
    close: () => server.close(),
  };
}
