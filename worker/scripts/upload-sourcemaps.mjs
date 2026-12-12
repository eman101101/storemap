#!/usr/bin/env node
/**
 * Upload a release's source maps to the error tracker — Sentry or a
 * self-hosted GlitchTip — so an error's frames can be shown in the original
 * source instead of the bundled one. Plain Node, no dependencies.
 *
 *   node scripts/upload-sourcemaps.mjs --release <commit> <path>...
 *
 * A <path> is a file, or a directory: every *.map below a directory is taken,
 * so frontend/dist/assets gives the SPA's maps and not the scripts beside them.
 * (The SPA build writes maps only when asked — VITE_SOURCEMAPS=1, as
 * scripts/deploy.mjs and CI's "Source maps" step do; a plain build has none.)
 *
 * Maps must be on the release BEFORE its errors arrive: the tracker does not
 * apply them to events it already has. The inputs are listed with main(); the
 * name a file goes up under, with artifactName().
 *
 * Verified only against a local stand-in for the API
 * (test/upload-sourcemaps.test.ts), never against the real service.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: node scripts/upload-sourcemaps.mjs --release <commit> [--dsn <dsn>] <path>...
  <path> is a file, or a directory: every *.map below it is uploaded.
  Also needed: SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT and SENTRY_DSN (or --dsn).`;

/** The site's root for a file: the nearest directory above it holding an index.html. */
function webRootOf(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * The name a map is uploaded under. A frame of an error names a script, and the
 * tracker looks for the map by that name among the release's files. Each file
 * goes up as:
 *   - its path below the site's root — the directory holding index.html —
 *     with ~/ in place of scheme and host, which matches that path on any
 *     domain:   frontend/dist/assets/<file>.map   ->  ~/assets/<file>.map
 *   - or, for a script no web root serves (the bundled Worker), its file
 *     name alone:            <outdir>/index.js.map ->  ~/index.js.map
 */
export function artifactName(file) {
  const absolute = path.resolve(file);
  const root = webRootOf(absolute);
  const relative = root ? path.relative(root, absolute).split(path.sep).join('/') : path.basename(absolute);
  return `~/${relative}`;
}

/**
 * Where the API lives, read off the DSN's host: *.ingest.sentry.io and
 * *.ingest.us.sentry.io mean https://sentry.io, *.ingest.de.sentry.io means
 * https://de.sentry.io, and any other host (GlitchTip, self-hosted Sentry) is
 * the API's own host. SENTRY_URL is for a host that rule does not get right.
 */
export function apiBase(dsn) {
  let url;
  try {
    url = new URL(dsn);
  } catch {
    url = null;
  }
  if (!url || !url.username || !/^https?:$/.test(url.protocol)) {
    throw new Error(`"${dsn}" is not a DSN (it looks like https://<key>@<host>/<project id>)`);
  }
  const host = url.hostname;
  if (/(^|\.)ingest(\.us)?\.sentry\.io$/.test(host)) return 'https://sentry.io';
  if (/(^|\.)ingest\.de\.sentry\.io$/.test(host)) return 'https://de.sentry.io';
  return url.origin;
}

/** The files a path stands for: itself, or every *.map below it. */
function expand(target) {
  if (!fs.existsSync(target)) throw new Error(`nothing at ${target}`);
  if (fs.statSync(target).isFile()) return [path.resolve(target)];
  return fs
    .readdirSync(target, { recursive: true })
    .map((entry) => path.join(target, String(entry)))
    .filter((file) => file.endsWith('.map') && fs.statSync(file).isFile())
    .sort();
}

/** The answer's first line, for an error message: a refusal can be a page. */
const excerpt = (text) => text.trim().split('\n')[0].slice(0, 300);

export async function uploadSourceMaps({ token, org, project, dsn, release, paths, baseUrl, log = console.log }) {
  const need = (value, name) => {
    if (!value) throw new Error(`${name} is missing`);
  };
  need(token, 'SENTRY_AUTH_TOKEN');
  need(org, 'SENTRY_ORG');
  need(project, 'SENTRY_PROJECT');
  need(dsn, 'SENTRY_DSN (or --dsn)');
  need(release, '--release');
  const files = [...new Set((paths ?? []).flatMap(expand))];
  if (!files.length) throw new Error('no files to upload: no *.map under the paths given');
  const base = String(baseUrl || apiBase(dsn)).replace(/\/+$/, '');
  const auth = { Authorization: `Bearer ${token}` };
  const orgPath = encodeURIComponent(org);
  const projectPath = `${orgPath}/${encodeURIComponent(project)}`;

  log(`Release ${release}: ${files.length} file(s) for ${org}/${project}, API at ${base}`);

  // 1. the release. One that is already there is as good as one made here.
  const made = await fetch(`${base}/api/0/organizations/${orgPath}/releases/`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: release, projects: [project] }),
  });
  const madeText = await made.text();
  if (!made.ok && !/already exist/i.test(madeText)) {
    throw new Error(`the release could not be made: HTTP ${made.status} ${excerpt(madeText)}`);
  }
  log(made.ok ? '  the release was created' : '  the release already existed');

  // 2. its files, each as multipart: the name to file it under, and the file.
  const uploaded = [];
  for (const file of files) {
    const name = artifactName(file);
    const form = new FormData();
    form.append('name', name);
    form.append('file', new Blob([fs.readFileSync(file)]), path.basename(file));
    const res = await fetch(`${base}/api/0/projects/${projectPath}/releases/${encodeURIComponent(release)}/files/`, {
      method: 'POST',
      headers: auth,
      body: form,
    });
    const text = await res.text();
    if (!res.ok && !/already exist/i.test(text)) {
      throw new Error(`${name} was refused: HTTP ${res.status} ${excerpt(text)}`);
    }
    const bytes = fs.statSync(file).size;
    uploaded.push({ path: file, name, bytes });
    log(`  ${name}  <-  ${file} (${Math.max(1, Math.round(bytes / 1024))} KB)${res.ok ? '' : ' — already on the release'}`);
  }

  // WHAT TO CHECK, every first time. What is printed above — the release and
  // every file, tracker name and local path side by side — is for this: in the
  // tracker, open the release (Sentry: Settings -> Releases -> <release> ->
  // Artifacts; GlitchTip: Releases -> <release> -> Source maps) and check the
  // list shows the same names. Then cause an error in the deployed build and
  // open it: the frames should read as the original files. If a frame still
  // shows the bundle (`index-abc123.js:1:2345`), its filename and the artifact
  // names here do not line up — compare the two. A Worker frame is the open
  // case: the name the runtime gives the deployed script is not known from
  // here, so its two files go up as ~/index.js and ~/index.js.map; if the
  // frame says otherwise, that is the mismatch.
  log(`Release ${release}: ${uploaded.length} file(s) in all.`);
  log(`Check it: Sentry Settings -> Releases -> ${release} -> Artifacts (GlitchTip: Releases -> ${release} -> Source maps) must list the same names.`);
  return { release, created: made.ok, files: uploaded };
}

/**
 * The inputs, from the environment unless flagged:
 *   SENTRY_AUTH_TOKEN   a token allowed to create releases and upload their
 *                       files for the project (the project:releases scope, or
 *                       org:ci), with org:read and project:read
 *   SENTRY_ORG          the organization's slug
 *   SENTRY_PROJECT      the project's slug
 *   SENTRY_DSN          the project's DSN. Only its host is read, to find the
 *                       API (apiBase).
 *   SENTRY_URL          optional: the API's base URL, for a host that rule
 *                       does not get right. The base is printed when it is used.
 *   --dsn <dsn>         ahead of SENTRY_DSN
 *   --release <commit>  the release the files belong to — the commit the
 *                       build came from, the same value the build baked in as
 *                       its release (__RELEASE__ in worker/src/errors.ts and
 *                       frontend/src/lib/reporter.ts)
 */
export async function main(argv, env, io = {}) {
  const log = io.log || console.log;
  const error = io.error || console.error;
  const flags = {};
  const paths = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--release' || arg === '--dsn') {
      flags[arg.slice(2)] = argv[i + 1] || '';
      i += 1;
    } else if (arg.startsWith('--release=') || arg.startsWith('--dsn=')) {
      flags[arg.slice(2, arg.indexOf('='))] = arg.slice(arg.indexOf('=') + 1);
    } else if (arg === '--help' || arg === '-h') {
      log(USAGE);
      return 0;
    } else if (arg.startsWith('--')) {
      error(`upload-sourcemaps: unknown flag ${arg}`);
      log(USAGE);
      return 1;
    } else {
      paths.push(arg);
    }
  }
  try {
    if (!flags.release) throw new Error('--release is missing: the commit the build came from');
    if (!paths.length) throw new Error('no files given: pass frontend/dist/assets and the Worker bundle');
    await uploadSourceMaps({
      token: env.SENTRY_AUTH_TOKEN,
      org: env.SENTRY_ORG,
      project: env.SENTRY_PROJECT,
      dsn: flags.dsn || env.SENTRY_DSN,
      release: flags.release,
      paths,
      baseUrl: env.SENTRY_URL,
      log,
    });
    return 0;
  } catch (err) {
    error(`upload-sourcemaps: ${err.message}`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
