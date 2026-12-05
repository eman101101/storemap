#!/usr/bin/env node
/**
 * Deploy StoreMap as one release — the commit in the working tree — and, when
 * the tracker's token is at hand, give the tracker that release's source maps.
 * Run from worker/:
 *
 *   npm run deploy                  build the SPA, then upload it and the Worker
 *   npm run deploy -- --dry-run     the whole chain, but nothing is deployed
 *
 * In order:
 *   1. Name the release: the full commit sha.
 *   2. Build the SPA, with VITE_RELEASE (the release, baked into the bundle)
 *      and VITE_SOURCEMAPS=1. Source maps are off by default (vite.config.ts):
 *      only this build and CI's ask for them.
 *   3. With SENTRY_AUTH_TOKEN set: build the Worker bundle locally
 *      (`wrangler deploy --dry-run --outdir`) to get its source map, then
 *      upload the maps (scripts/upload-sourcemaps.mjs). A failure there
 *      warns and goes on: it must never stop a deploy.
 *   4. Delete every *.map from frontend/dist, so the source is never
 *      published. (Step 2 asked for them, hidden, for step 3 — with or
 *      without the token, so that the build is always CI's.)
 *   5. `wrangler deploy`, with the same release baked into the Worker
 *      (`--define __RELEASE__`). In --dry-run this last command is
 *      `wrangler deploy --dry-run`, which touches nothing remote.
 *
 * With no tracker variables set, this is the two commands it always was — the
 * SPA build, then wrangler deploy — plus the release.
 *
 * THE STAMP. A build is stamped (__BUILD_ID__ in vite.config.ts) so that the
 * offline service worker, which keeps maps for 30 days, cannot answer with an
 * earlier build's. The stamp protects against a change of code, and nothing
 * else: identical code means identical layouts. So a CLEAN tree names its
 * stamp — VITE_BUILD_ID is the release — and the build becomes reproducible:
 * every build of a commit makes the very same files, which is what lets the
 * maps CI uploaded for that commit (ci.yml, "Source maps") fit this deploy.
 * A tree with uncommitted changes is no commit's code: its stamp stays the
 * build time, as it always was, and only maps uploaded from this machine
 * fit it. (A redeploy of the same commit therefore keeps its stamp: the code
 * did not change.)
 *
 * THE DSN. The SPA bundle embeds the DSN the SPA reports to
 * (VITE_SENTRY_DSN, read by lib/reporter.ts): with one, without one, and with
 * an empty one are three different bundles. So CI must be given the same
 * value a deploy of that commit is given — the repository variable
 * VITE_SENTRY_DSN, or a committed frontend/.env.production, which both read.
 *
 * NOT VERIFIED: that a GitHub runner and this machine build byte-identical
 * bundles from one commit. Only that two builds on one machine do. If a
 * deploy's frames stay unresolved, compare the file names the CI step printed
 * with the release's artifacts in the tracker.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(here, '..');
const ROOT = path.resolve(WORKER, '..');
const WRANGLER = path.join(WORKER, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const UPLOAD = path.join(WORKER, 'scripts', 'upload-sourcemaps.mjs');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const USAGE = 'Usage: npm run deploy [-- --dry-run]   (from worker/)';

/** Runs a command where the operator can see it; its output is captured only when asked for. */
function runCommand(command, args, { cwd = WORKER, env = process.env, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  return { status: result.status ?? 1, stdout: capture ? String(result.stdout ?? '') : '' };
}

/** Every *.map below a directory, gone. Returns how many. */
function removeMaps(dir) {
  if (!fs.existsSync(dir)) return 0;
  const maps = fs
    .readdirSync(dir, { recursive: true })
    .map((entry) => path.join(dir, String(entry)))
    .filter((file) => file.endsWith('.map') && fs.statSync(file).isFile());
  for (const file of maps) fs.rmSync(file);
  return maps.length;
}

export async function deploy({ argv = process.argv.slice(2), env = process.env, root = ROOT, run = runCommand, log = console.log, warn = console.error } = {}) {
  const unknown = argv.filter((arg) => arg !== '--dry-run');
  if (unknown.length) {
    warn(`deploy: unknown argument ${unknown.join(' ')} — nothing was run.\n${USAGE}`);
    return 2;
  }
  const dryRun = argv.includes('--dry-run');
  const dist = path.join(root, 'frontend', 'dist');
  const config = path.join(root, 'wrangler.jsonc');

  // 1. The release: the commit the build comes from.
  const head = await run('git', ['rev-parse', 'HEAD'], { cwd: root, capture: true });
  const status = head.status === 0 ? await run('git', ['status', '--porcelain'], { cwd: root, capture: true }) : { status: 1, stdout: '' };
  const clean = head.status === 0 && status.status === 0 && status.stdout.trim() === '';
  const release = head.status === 0 ? head.stdout.trim() : 'dev';
  if (head.status !== 0) warn('deploy: this is not a git checkout — the release is "dev", and no source maps uploaded elsewhere will fit this build.');
  log(`Release ${release}${clean ? '' : ' (with uncommitted changes)'}${dryRun ? '  — dry run' : ''}`);
  const define = `__RELEASE__:"${release}"`;

  // 2. The SPA. A clean tree names its stamp (see the head of this file).
  const stamp = {};
  if (clean) stamp.VITE_BUILD_ID = release;
  else if (head.status === 0) warn('deploy: uncommitted changes — this build is stamped with the build time, so source maps uploaded elsewhere (CI) will not fit it.');
  // The bundle embeds the DSN the SPA reports to: a build with one is a
  // different bundle from a build without (other file names), so CI must be
  // given the very same value — its VITE_SENTRY_DSN variable — or the maps it
  // uploaded will not fit this build. An empty one is left out: it too would
  // build something else.
  const { VITE_SENTRY_DSN: dsn, ...rest } = env;
  // Maps are off by default (vite.config.ts). This build asks for them with or
  // without the token: what is deployed is then always the very build CI
  // uploaded maps for, and step 4 takes them out before anything is shipped.
  const buildEnv = { ...rest, VITE_RELEASE: release, VITE_SOURCEMAPS: '1', ...stamp, ...(dsn ? { VITE_SENTRY_DSN: dsn } : {}) };
  if (dsn) log(`The SPA reports to the tracker: CI must be given this very same DSN (its VITE_SENTRY_DSN), or the maps it uploaded will not fit this build.`);
  log(`Building the SPA (frontend/)…`);
  const built = await run(NPM, ['--prefix', path.join(root, 'frontend'), 'run', 'build'], { env: buildEnv });
  if (built.status !== 0) {
    warn(`deploy: the SPA build failed — nothing was deployed.`);
    return built.status;
  }

  // 3. The maps. Only with the token: nothing here is needed to deploy.
  if (env.SENTRY_AUTH_TOKEN) {
    const outdir = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-worker-bundle-'));
    try {
      log(`Building the Worker bundle locally, for its source map…`);
      const bundled = await run(process.execPath, [WRANGLER, 'deploy', '--config', config, '--dry-run', '--outdir', outdir, '--define', define]);
      if (bundled.status !== 0) {
        warn('deploy: the Worker bundle could not be built locally — its source map is not uploaded. Continuing.');
      } else {
        log(`Uploading the source maps…`);
        // the script and its map — not the README wrangler leaves beside them
        const bundle = fs
          .readdirSync(outdir)
          .filter((file) => /^index\.js(\.map)?$/.test(file))
          .sort()
          .map((file) => path.join(outdir, file));
        if (!bundle.length) warn(`deploy: no index.js or index.js.map in ${outdir} — the Worker's source map is not uploaded. Continuing.`);
        // the tracker's variables are the environment the upload reads
        const uploaded = await run(process.execPath, [UPLOAD, '--release', release, path.join(dist, 'assets'), ...bundle], { env });
        if (uploaded.status !== 0) {
          // a deploy must never stop for the tracker's sake
          warn(`deploy: the source maps were NOT uploaded (exit ${uploaded.status}). Continuing.`);
          warn(`  To upload them by hand, before this release's first error:\n    node scripts/upload-sourcemaps.mjs --release ${release} ${dist}/assets`);
        }
      }
    } finally {
      fs.rmSync(outdir, { recursive: true, force: true });
    }
  } else {
    log('No SENTRY_AUTH_TOKEN: the source maps are not uploaded from here (CI uploads them for main\'s commits).');
  }

  // 4. The maps leave the site: with the source in them, they are not for publishing.
  const removed = removeMaps(dist);
  log(`Removed ${removed} source map(s) from ${path.join(root, 'frontend', 'dist')}: the source is not published.`);

  // 5. The deploy.
  log(dryRun ? 'Running wrangler deploy --dry-run…' : 'Deploying…');
  const deployed = await run(process.execPath, [WRANGLER, 'deploy', '--config', config, '--define', define, ...(dryRun ? ['--dry-run'] : [])]);
  if (deployed.status !== 0) return deployed.status;
  if (dryRun) {
    log('');
    log('--dry-run: NOTHING WAS DEPLOYED. Everything above ran for real (the SPA was built, the maps were');
    log('uploaded if a token was set, the maps left frontend/dist); only this last step, the deploy, was dry.');
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  deploy().then((code) => {
    process.exitCode = code;
  });
}
