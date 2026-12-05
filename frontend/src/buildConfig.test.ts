/**
 * What a build of the SPA is told to make (vite.config.ts). Source maps only
 * when a build asks for them: they carry the source, and a build nobody
 * collects them for — a plain `npm run build`, the Worker's test harness, a
 * direct `wrangler deploy` — must not leave any to forget to delete. And the
 * stamp and the release that a deploy and CI name.
 */
// @vitest-environment node
// (the config imports Vite, which does not load in the jsdom environment the rest of the suite runs in)
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigEnv, UserConfig } from 'vite';
import configure from '../vite.config';

const BUILD: ConfigEnv = { command: 'build', mode: 'production', isSsrBuild: false, isPreview: false };
const build = async (): Promise<UserConfig> => (await configure(BUILD)) as UserConfig;
/** What a `define` entry becomes in the bundle: a JSON literal. */
const defined = (config: UserConfig, name: string) => JSON.parse(String(config.define?.[name])) as string;

afterEach(() => vi.unstubAllEnvs());

describe('the SPA build, as configured', () => {
  it('writes no source maps by default: a plain build has none to forget to delete before a deploy', async () => {
    expect((await build()).build?.sourcemap).toBe(false);
  });

  it('writes them, hidden, for the build that asks (VITE_SOURCEMAPS) — beside the scripts, with no script pointing at them', async () => {
    vi.stubEnv('VITE_SOURCEMAPS', '1');
    expect((await build()).build?.sourcemap).toBe('hidden');
  });

  it('takes an empty VITE_SOURCEMAPS as no ask at all', async () => {
    vi.stubEnv('VITE_SOURCEMAPS', '');
    expect((await build()).build?.sourcemap).toBe(false);
  });

  it('names the release "dev" unless VITE_RELEASE says which commit the build came from', async () => {
    expect(defined(await build(), '__RELEASE__')).toBe('dev');
    vi.stubEnv('VITE_RELEASE', 'fc36137c74aa3975406e14049536b31db64f26e1');
    expect(defined(await build(), '__RELEASE__')).toBe('fc36137c74aa3975406e14049536b31db64f26e1');
  });

  it('stamps the build with the build time unless VITE_BUILD_ID names the stamp', async () => {
    expect(defined(await build(), '__BUILD_ID__')).toMatch(/^\d{13}$/);
    vi.stubEnv('VITE_BUILD_ID', 'fc36137c74aa3975406e14049536b31db64f26e1');
    expect(defined(await build(), '__BUILD_ID__')).toBe('fc36137c74aa3975406e14049536b31db64f26e1');
  });
});
