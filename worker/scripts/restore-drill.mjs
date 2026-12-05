#!/usr/bin/env node
/**
 * Restore drill: put a backup into a database that is not the real one, and
 * prove that every table came back to the count its manifest promised. A
 * backup no one has ever restored is a hope, not a backup: run this after the
 * first one is written, and now and then after that. Run from worker/:
 *
 *   node scripts/restore-drill.mjs --file dump.sql.gz
 *       A dump in hand.
 *   node scripts/restore-drill.mjs --remote --key backups/storemap-<timestamp>.sql.gz
 *       One still in the real bucket: fetched, then the same drill. The key is
 *       in the line the Worker logs when it writes a backup. (`--bucket` names
 *       another bucket; the default is storemap-media.)
 *   --keep
 *       Leave the temporary directory — the restored database in it — where
 *       the last line of the run says.
 *
 * WHAT IT TOUCHES. One temporary directory, in the system's temp folder: a
 * config written for the occasion (one D1 binding, a made-up id), the dump,
 * and the throwaway local D1 the two are restored into. It is removed at the
 * end. With --remote, one read of the real bucket — the only command in here
 * that carries that flag — and nothing is ever written to the bucket. The real
 * database is not touched, nor the deployed Worker.
 *
 * THE RESTORE is the operator's own command, run locally, against that
 * throwaway database:
 *
 *   npx wrangler d1 execute <database> --local --file dump.sql
 *
 * so what is drilled is wrangler's splitting and batching of the dump, the
 * same a restore by hand gets. To restore for real, it is the same command
 * with --remote, on the repository's own config — after reading what a dump
 * does (src/backup.ts): it replaces every table it names.
 *
 * THE COUNTS. A dump ends with its manifest: when it was taken, how many rows
 * of each table it holds, and what it left out. After the restore every table
 * is counted and set beside the manifest's number, and the exit is 0 only if
 * they all agree and no foreign key points at a row that is not there.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.resolve(here, '..');
const WRANGLER = path.join(WORKER, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
/** The throwaway database: a name in the config written for it, and nowhere else. */
const DATABASE = 'storemap-restore-drill';
const MARKER = '-- storemap-backup ';
const BUCKET = 'storemap-media';

const USAGE = `Usage, from worker/:
  node scripts/restore-drill.mjs --file <dump.sql.gz>
      a dump in hand
  node scripts/restore-drill.mjs --remote --key backups/storemap-<timestamp>.sql.gz [--bucket ${BUCKET}]
      one still in the real bucket: fetched — a read — then drilled like the first
  either, with --keep: leave the temporary directory where it is`;

/** Runs a command where the operator can see it; its output is captured only when asked for. */
function runCommand(command, args, { cwd = WORKER, env = process.env, capture = false } = {}) {
  const binary = capture === 'binary';
  const result = spawnSync(command, args, {
    cwd,
    env,
    // an object from the bucket is bytes; the rest is text
    encoding: capture && !binary ? 'utf8' : undefined,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  return { status: result.status ?? 1, stdout: capture ? (result.stdout ?? (binary ? Buffer.alloc(0) : '')) : '' };
}

/** The arguments: `--file <path>`, `--remote`, `--key <object>`, `--bucket <name>`, `--keep`. */
function parse(argv) {
  const opts = { file: '', remote: false, key: '', bucket: BUCKET, keep: false, help: false, error: '' };
  const takes = { '--file': 'file', '--key': 'key', '--bucket': 'bucket' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--remote') opts.remote = true;
    else if (arg === '--keep') opts.keep = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (takes[arg]) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        opts.error = `${arg} needs a value`;
        break;
      }
      opts[takes[arg]] = value;
      i++;
    } else {
      opts.error = `unknown argument ${arg}`;
      break;
    }
  }
  return opts;
}

/** The manifest a dump ends with, or null if this is not one. */
function manifestOf(sql) {
  const last = sql.trimEnd().split('\n').at(-1);
  if (!last?.startsWith(MARKER)) return null;
  try {
    const manifest = JSON.parse(last.slice(MARKER.length));
    return manifest && typeof manifest === 'object' && manifest.counts ? manifest : null;
  } catch {
    return null;
  }
}

export async function restoreDrill({
  argv = process.argv.slice(2),
  env = process.env,
  tmp = os.tmpdir(),
  run = runCommand,
  log = console.log,
  warn = console.error,
} = {}) {
  const opts = parse(argv);
  const refuse = (why) => {
    warn(`restore-drill: ${why} — nothing was run.\n${USAGE}`);
    return 2;
  };
  if (opts.error) return refuse(opts.error);
  if (opts.help) {
    log(USAGE);
    return 0;
  }
  if (!opts.file && !opts.remote && !opts.key) return refuse('nothing to restore: --file, or --remote with --key');
  if (opts.file && (opts.remote || opts.key)) return refuse('--file is a dump in hand and --remote one in the bucket: one of the two');
  if (opts.remote && !opts.key) return refuse('--remote needs --key: wrangler cannot list a bucket, so the backup must be named');
  if (opts.key && !opts.remote) return refuse('--key is the name of an object in the bucket: it needs --remote, which reads the real bucket');
  if (opts.remote && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(opts.key)) return refuse('--key is not an object name');

  // 1. The dump: from a file, or read out of the bucket.
  let zipped;
  let source = opts.file;
  if (opts.remote) {
    source = `${opts.bucket}/${opts.key}`;
    log(`fetching ${source} from the bucket (a read)…`);
    const got = await run(process.execPath, [WRANGLER, 'r2', 'object', 'get', source, '--remote', '--pipe'], { capture: 'binary' });
    if (got.status !== 0) {
      warn(`restore-drill: could not fetch ${source} (exit ${got.status})`);
      return 1;
    }
    zipped = got.stdout;
  } else {
    try {
      zipped = fs.readFileSync(opts.file);
    } catch (err) {
      warn(`restore-drill: cannot read ${opts.file}: ${err.message}`);
      return 1;
    }
  }
  let sql;
  try {
    sql = gunzipSync(new Uint8Array(zipped)).toString('utf8');
  } catch (err) {
    warn(`restore-drill: ${source} is not a gzipped dump: ${err.message}`);
    return 1;
  }
  const manifest = manifestOf(sql);
  if (!manifest) {
    warn(`restore-drill: ${source} does not end with a StoreMap backup manifest — not restoring it`);
    return 1;
  }
  const counts = Object.keys(manifest.counts);

  // 2. Into a throwaway database, by the operator's own command.
  const dir = fs.mkdtempSync(path.join(tmp, 'storemap-restore-drill-'));
  try {
    const config = path.join(dir, 'wrangler.jsonc');
    fs.writeFileSync(config, JSON.stringify({ name: DATABASE, d1_databases: [{ binding: 'DB', database_name: DATABASE, database_id: randomUUID() }] }, null, 2));
    fs.writeFileSync(path.join(dir, 'dump.sql'), sql);
    // every command from here on is --local: this database exists on this machine only
    const local = [WRANGLER, 'd1', 'execute', DATABASE, '--local', '--config', config, '--persist-to', path.join(dir, 'state')];
    // its output is kept, not shown: wrangler prints a line for every command
    // it ran — thousands, for a large store. On success only its own summary.
    const started = Date.now();
    const restored = await run(process.execPath, [...local, '--file', path.join(dir, 'dump.sql')], { cwd: dir, env, capture: true });
    const said = String(restored.stdout);
    if (restored.status !== 0) {
      warn(`restore-drill: the restore did not complete (exit ${restored.status}):\n${said.trim().split('\n').slice(-20).join('\n')}`);
      return 1;
    }
    const summary = said.split('\n').find((line) => /commands? executed/.test(line));
    log(summary?.trim() ?? 'the dump was applied');
    const restoreMs = Date.now() - started;

    // 3. Every table counted where it stands, next to what the manifest promised.
    //    One statement: D1 allows five terms in a compound SELECT, and there are more tables than that.
    const probe = `SELECT ${counts.map((table, i) => `(SELECT COUNT(*) FROM "${table.replaceAll('"', '""')}") AS "n${i}"`).join(', ')}; PRAGMA foreign_key_check;`;
    const checked = await run(process.execPath, [...local, '--command', probe, '--json'], { cwd: dir, env, capture: true });
    let answers;
    try {
      answers = JSON.parse(String(checked.stdout).slice(String(checked.stdout).indexOf('[')));
    } catch {
      answers = null;
    }
    if (checked.status !== 0 || !Array.isArray(answers)) {
      warn(`restore-drill: could not count the restored tables (exit ${checked.status})`);
      return 1;
    }
    const live = answers[0]?.results?.[0] ?? {};
    const dangling = answers[1]?.results ?? [];

    const total = counts.reduce((sum, table) => sum + Number(manifest.counts[table]), 0);
    log('');
    log(`restored ${source} (taken ${manifest.takenAt}): ${counts.length} tables, ${total} rows in ${(restoreMs / 1000).toFixed(1)} s`);
    log('');
    const width = Math.max(...counts.map((table) => table.length), 'table'.length);
    log(`${'table'.padEnd(width)}   manifest        live`);
    let wrong = dangling.length ? 1 : 0;
    for (const [i, table] of counts.entries()) {
      const expected = Number(manifest.counts[table]);
      const actual = Number(live[`n${i}`]);
      if (actual !== expected) wrong++;
      log(`${table.padEnd(width)}   ${String(expected).padStart(8)}   ${(Number.isFinite(actual) ? String(actual) : 'MISSING').padStart(8)}   ${actual === expected ? 'ok' : 'MISMATCH'}`);
    }
    for (const [table, { rows, reason }] of Object.entries(manifest.skipped ?? {})) {
      log(`not in the dump: ${rows} rows of ${table} — ${reason}`);
    }
    log(`foreign keys: ${dangling.length} pointing at a row that is not there${dangling.length ? '   MISMATCH' : ''}`);
    log('');
    log(wrong ? `${wrong} ${wrong === 1 ? 'check does' : 'checks do'} not match the manifest: this is not the database that was backed up` : 'every table is at its manifest count, and every foreign key resolves');
    return wrong ? 1 : 0;
  } finally {
    if (opts.keep) log(`kept: ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  restoreDrill().then((code) => {
    process.exitCode = code;
  });
}
