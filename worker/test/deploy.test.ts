/**
 * The deploy chain (scripts/deploy.mjs): which commands it runs, in order, in
 * each of its shapes — with nothing configured, with the tracker's token, in
 * --dry-run — and the two things it must always see to: the source maps are
 * out of the site before anything is deployed, and a failed upload never
 * stops a deploy.
 */
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's os types are not in the worker's tsconfig; tests run under Node
import os from 'node:os';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deploy } from '../scripts/deploy.mjs';

const SHA = 'fc36137c74aa3975406e14049536b31db64f26e1';
const NODE = process.execPath;
const TRACKER = { SENTRY_AUTH_TOKEN: 'TOP-TOKEN', SENTRY_ORG: 'the-org', SENTRY_PROJECT: 'the-project', SENTRY_DSN: 'https://public@sentry.example.com/7' };

let root = '';
let logs: string[];
let warnings: string[];

interface Call {
  /** What the command is, without its paths: `npm run build`, `node wrangler.js deploy`. */
  name: string;
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
}

function nameOf(command: string, args: string[]): string {
  if (command === NODE) {
    // the script, and its subcommand when it has one: `node wrangler.js deploy`
    const sub = args[1] && !args[1].startsWith('-') ? ` ${args[1]}` : '';
    return `node ${path.basename(args[0])}${sub}`;
  }
  if (command === 'git') return `git ${args.join(' ')}`;
  return `npm ${args.slice(-2).join(' ')}`;
}

/** A built site: two scripts, two maps, an index. */
function site() {
  fs.rmSync(root, { recursive: true, force: true });
  for (const file of ['index.html', 'assets/app.js', 'assets/app.js.map', 'assets/chunk.css', 'assets/chunk.css.map']) {
    fs.mkdirSync(path.dirname(path.join(root, 'frontend/dist', file)), { recursive: true });
    fs.writeFileSync(path.join(root, 'frontend/dist', file), 'x');
  }
  fs.writeFileSync(path.join(root, 'wrangler.jsonc'), '{}');
}
const filesLeft = () =>
  fs
    .readdirSync(path.join(root, 'frontend/dist'), { recursive: true })
    .map((entry: string) => path.join(root, 'frontend/dist', entry))
    .filter((file: string) => fs.statSync(file).isFile())
    .map((file: string) => path.relative(path.join(root, 'frontend/dist'), file))
    .sort();

/** What git says about the tree. */
const IN_GIT = { 'git rev-parse HEAD': `${SHA}\n`, 'git status --porcelain': '' };
const DIRTY = { 'git rev-parse HEAD': `${SHA}\n`, 'git status --porcelain': ' M src/app.ts\n' };

/** Stands in for every command the chain runs, writes each one down, and answers as told. */
function recorder(answers: { stdout?: Record<string, string>; failOn?: (call: Call, seen: number) => boolean } = {}) {
  const calls: Call[] = [];
  const run = vi.fn(async (command: string, args: string[], options: { env?: Record<string, string | undefined> } = {}) => {
    const call: Call = { name: nameOf(command, args), command, args, env: options.env ?? {} };
    calls.push(call);
    // what the local bundle step leaves behind, as wrangler does: the script, its map, and a README
    const outdir = args[args.indexOf('--outdir') + 1];
    if (call.name === 'node wrangler.js deploy' && args.includes('--outdir') && howManyLater(calls, call.name) === 1) {
      fs.mkdirSync(outdir, { recursive: true });
      for (const file of ['index.js', 'index.js.map', 'README.md']) fs.writeFileSync(path.join(outdir, file), 'x');
    }
    const howMany = calls.filter((c) => c.name === call.name).length;
    const status = answers.failOn?.(call, howMany) ? 1 : 0;
    const stdout = Object.entries(answers.stdout ?? {}).find(([name]) => name === call.name)?.[1] ?? '';
    return { status, stdout };
  });
  return { calls, run };
}

const howManyLater = (calls: Call[], name: string) => calls.filter((c) => c.name === name).length;
/** What the SPA build reads off its environment — only VITE_* names reach the bundle. */
const viteVariables = (call: Call) => Object.fromEntries(Object.entries(call.env).filter(([key]) => key.startsWith('VITE_')));
const inCleanGit = () => recorder({ stdout: IN_GIT });
const names = (calls: Call[]) => calls.map((c) => c.name);
const only = (calls: Call[], name: string): Call => {
  const found = calls.filter((c) => c.name === name);
  expect(found, name).toHaveLength(1);
  return found[0];
};
const THE_TWO = ['git rev-parse HEAD', 'git status --porcelain', 'npm run build', 'node wrangler.js deploy'];
const WITH_MAPS = ['git rev-parse HEAD', 'git status --porcelain', 'npm run build', 'node wrangler.js deploy', 'node upload-sourcemaps.mjs', 'node wrangler.js deploy'];
const NO_MAPS_LEFT = ['assets/app.js', 'assets/chunk.css', 'index.html'];

async function run(argv: string[], env: Record<string, string | undefined>, rec: ReturnType<typeof recorder>) {
  return deploy({ argv, env, root, run: rec.run, log: (line: string) => logs.push(line), warn: (line: string) => warnings.push(line) });
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-deploy-'));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  site();
  logs = [];
  warnings = [];
});

describe('deploy — with nothing configured', () => {
  it('is the two commands it always were — the SPA build, then wrangler deploy — with the release baked into the Worker', async () => {
    const rec = inCleanGit();
    expect(await run([], {}, rec)).toBe(0);
    expect(names(rec.calls)).toEqual(THE_TWO);
    const deployed = only(rec.calls, 'node wrangler.js deploy');
    expect(deployed.command).toBe(NODE);
    expect(deployed.args.slice(1)).toEqual(['deploy', '--config', path.join(root, 'wrangler.jsonc'), '--define', `__RELEASE__:"${SHA}"`]);
    expect(logs.join('\n')).toMatch(/not uploaded/i);
    expect(warnings).toEqual([]);
  });

  it('builds the SPA with the release and, for a clean tree, the same value as its stamp', async () => {
    const rec = inCleanGit();
    await run([], {}, rec);
    const build = only(rec.calls, 'npm run build');
    expect(build.args).toEqual(['--prefix', path.join(root, 'frontend'), 'run', 'build']);
    expect(build.env.VITE_RELEASE).toBe(SHA);
    expect(build.env.VITE_BUILD_ID).toBe(SHA);
    // a plain build writes no maps (vite.config.ts): this build asks for them
    expect(build.env.VITE_SOURCEMAPS).toBe('1');
  });

  it('takes every source map out of the site before deploying, and nothing else', async () => {
    const rec = inCleanGit();
    await run([], {}, rec);
    expect(filesLeft()).toEqual(NO_MAPS_LEFT);
    // the deploy is the last thing it runs: the maps were gone before it
    expect(names(rec.calls).at(-1)).toBe('node wrangler.js deploy');
    expect(logs.join('\n')).toMatch(/Removed 2 source map/);
  });
});

describe('deploy — the stamp of a build with uncommitted changes', () => {
  it('stays the build time: the SPA build gets the release but no stamp, and it says why', async () => {
    const rec = recorder({ stdout: DIRTY });
    expect(await run([], {}, rec)).toBe(0);
    const build = only(rec.calls, 'npm run build');
    expect(build.env.VITE_RELEASE).toBe(SHA);
    expect(build.env.VITE_BUILD_ID).toBeUndefined();
    expect(warnings.join('\n')).toMatch(/uncommitted changes/);
    expect(warnings.join('\n')).toMatch(/build time/);
    // the release is still the commit
    expect(only(rec.calls, 'node wrangler.js deploy').args.at(-1)).toBe(`__RELEASE__:"${SHA}"`);
  });
});

describe('deploy — with the tracker\'s token', () => {
  it('builds the Worker bundle locally, uploads the maps, then deploys', async () => {
    const rec = inCleanGit();
    expect(await run([], TRACKER, rec)).toBe(0);
    expect(names(rec.calls)).toEqual(WITH_MAPS);

    // the bundle: a local dry-run, into a temporary directory, with the same release
    const bundle = rec.calls[3];
    expect(bundle.args.slice(1)).toEqual(['deploy', '--config', path.join(root, 'wrangler.jsonc'), '--dry-run', '--outdir', expect.any(String), '--define', `__RELEASE__:"${SHA}"`]);
    const outdir = bundle.args[6];

    // the upload: the site's maps, the bundle and its map
    const upload = only(rec.calls, 'node upload-sourcemaps.mjs');
    expect(upload.command).toBe(NODE);
    expect(upload.args.slice(1)).toEqual(['--release', SHA, path.join(root, 'frontend/dist/assets'), path.join(outdir, 'index.js'), path.join(outdir, 'index.js.map')]);
    for (const name of ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT', 'SENTRY_DSN'] as const) expect(upload.env[name]).toBe(TRACKER[name]);

    // and the deploy itself is not a dry run
    expect(rec.calls[5].args).not.toContain('--dry-run');
    expect(filesLeft()).toEqual(NO_MAPS_LEFT);
    expect(warnings).toEqual([]);
  });

  it('builds the SPA exactly as it does without the token — so what is deployed is always the build CI uploaded maps for', async () => {
    const withToken = inCleanGit();
    expect(await run([], TRACKER, withToken)).toBe(0);
    const without = inCleanGit();
    expect(await run([], {}, without)).toBe(0);
    const buildWith = only(withToken.calls, 'npm run build');
    const buildWithout = only(without.calls, 'npm run build');
    expect(buildWith.args).toEqual(buildWithout.args);
    // everything the SPA build reads off its environment is the same on both paths
    expect(viteVariables(buildWith)).toEqual({ VITE_RELEASE: SHA, VITE_SOURCEMAPS: '1', VITE_BUILD_ID: SHA });
    expect(viteVariables(buildWithout)).toEqual(viteVariables(buildWith));
  });

  it('removes the temporary bundle afterwards', async () => {
    const rec = inCleanGit();
    await run([], TRACKER, rec);
    expect(fs.existsSync(rec.calls[3].args[6])).toBe(false);
  });

  it('goes on when the upload fails: a warning, and the deploy still runs', async () => {
    const rec = recorder({ stdout: IN_GIT, failOn: (call) => call.name === 'node upload-sourcemaps.mjs' });
    expect(await run([], TRACKER, rec)).toBe(0);
    expect(names(rec.calls)).toEqual(WITH_MAPS);
    expect(rec.calls[5].args).not.toContain('--dry-run');
    expect(warnings.join('\n')).toMatch(/not uploaded/i);
    // and how to do it by hand afterwards
    expect(warnings.join('\n')).toMatch(/upload-sourcemaps\.mjs --release/);
  });

  it('goes on when the bundle cannot be built: nothing to upload, the deploy still runs', async () => {
    const rec = recorder({ stdout: IN_GIT, failOn: (call, seen) => call.name === 'node wrangler.js deploy' && seen === 1 });
    expect(await run([], TRACKER, rec)).toBe(0);
    expect(names(rec.calls)).toEqual(['git rev-parse HEAD', 'git status --porcelain', 'npm run build', 'node wrangler.js deploy', 'node wrangler.js deploy']);
    expect(warnings.join('\n')).toMatch(/bundle could not be built/);
  });

  it('stops, with the exit code, when the deploy itself fails', async () => {
    const rec = recorder({ stdout: IN_GIT, failOn: (call, seen) => call.name === 'node wrangler.js deploy' && seen === 2 });
    expect(await run([], TRACKER, rec)).toBe(1);
    expect(names(rec.calls)).toEqual(WITH_MAPS);
  });
});

describe('deploy — the DSN the SPA reports to', () => {
  // The SPA bundle embeds it, so a build with one is a different bundle from a
  // build without — different file names — and the maps CI uploaded for the
  // one do not fit the other.
  it('is passed on to the SPA build, and it says that CI must be given the very same value', async () => {
    const rec = inCleanGit();
    expect(await run([], { VITE_SENTRY_DSN: 'https://public@sentry.example.com/7' }, rec)).toBe(0);
    expect(only(rec.calls, 'npm run build').env.VITE_SENTRY_DSN).toBe('https://public@sentry.example.com/7');
    expect(logs.join('\n')).toMatch(/CI.*same DSN/);
  });

  it('is left out entirely when there is none: an empty one builds a different bundle than no one at all', async () => {
    const rec = inCleanGit();
    expect(await run([], { VITE_SENTRY_DSN: '' }, rec)).toBe(0);
    const build = only(rec.calls, 'npm run build');
    expect(build.env.VITE_SENTRY_DSN).toBeUndefined();
    expect('VITE_SENTRY_DSN' in build.env).toBe(false);
    expect(viteVariables(build)).toEqual({ VITE_RELEASE: SHA, VITE_SOURCEMAPS: '1', VITE_BUILD_ID: SHA });
  });
});

describe('deploy --dry-run', () => {
  it('runs the whole chain, but the last command is wrangler deploy --dry-run, and it says that nothing was deployed', async () => {
    const rec = inCleanGit();
    expect(await run(['--dry-run'], TRACKER, rec)).toBe(0);
    expect(names(rec.calls)).toEqual(WITH_MAPS);
    expect(rec.calls.at(-1)?.args.at(-1)).toBe('--dry-run');
    // the bundle's dry-run was there before: the LAST command is the one that would have deployed
    expect(rec.calls.at(-1)?.name).toBe('node wrangler.js deploy');
    expect(logs.join('\n')).toMatch(/nothing was deployed/i);
  });

  it('does not hand --dry-run to the SPA build', async () => {
    const rec = inCleanGit();
    await run(['--dry-run'], {}, rec);
    expect(only(rec.calls, 'npm run build').args).not.toContain('--dry-run');
    expect(rec.calls.at(-1)?.args.at(-1)).toBe('--dry-run');
  });
});

describe('deploy — what stops it', () => {
  it('a failing SPA build stops the chain before anything is deployed', async () => {
    const rec = recorder({ stdout: IN_GIT, failOn: (call) => call.name === 'npm run build' });
    expect(await run([], TRACKER, rec)).toBe(1);
    expect(names(rec.calls)).toEqual(['git rev-parse HEAD', 'git status --porcelain', 'npm run build']);
    // nothing was tidied around a build that did not happen
    expect(filesLeft()).toContain('assets/app.js.map');
  });

  it('refuses an argument it does not know, rather than dropping it', async () => {
    const rec = inCleanGit();
    expect(await run(['--message', 'x'], {}, rec)).toBe(2);
    expect(rec.calls).toEqual([]);
    expect(warnings.join('\n')).toMatch(/--message/);
  });
});

describe('deploy — outside a git checkout', () => {
  it('calls the release "dev", says so, and still runs the two commands', async () => {
    const rec = recorder({ failOn: (call) => call.name.startsWith('git') });
    expect(await run([], {}, rec)).toBe(0);
    expect(only(rec.calls, 'npm run build').env.VITE_RELEASE).toBe('dev');
    expect(only(rec.calls, 'node wrangler.js deploy').args.at(-1)).toBe('__RELEASE__:"dev"');
    expect(warnings.join('\n')).toMatch(/not a git checkout/);
  });
});
