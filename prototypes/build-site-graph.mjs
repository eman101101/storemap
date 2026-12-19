#!/usr/bin/env node
/**
 * The site map's data, counted from the code: every file is a part, and every
 * import, call through the API client and table named in SQL is a line between
 * two parts.
 *
 *   node prototypes/build-site-graph.mjs            count again and write site-graph.html
 *   node prototypes/build-site-graph.mjs --check    count again and report; write nothing
 *
 * What cannot be counted — what a part is called, what it is for, the notes of
 * a read of the code — is written by hand in site-graph.prose.mjs, which also
 * says which files are drawn and which lines are drawn by hand.
 *
 * The counting refuses to guess. A file with no place on the map, a route or a
 * table the wording does not list, an import that leads nowhere, a call the
 * Worker has no route for: each stops the run and is named, so the map cannot
 * go stale quietly.
 *
 * Two things are counted by running them rather than by reading them, because
 * only the runner knows: the tests (each suite's own report) and the commit
 * (git). Both suites are run in full, which takes about a minute.
 *
 * For checking the counting itself against a map drawn earlier:
 *   --root=<dir>     read another tree — the commit a map was drawn from, checked out elsewhere
 *   --dump=<file>    write what the code alone says, without drawing
 *   --skip-tests     do not run the suites
 *   --loose          go on past disagreements, and list them
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as P from './site-graph.prose.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (name) => { const a = args.find((x) => x.startsWith('--' + name + '=')); return a ? a.slice(name.length + 3) : undefined; };
const flag = (name) => args.includes('--' + name);
const ROOT = path.resolve(arg('root') ?? path.join(HERE, '..'));
const PAGE = path.join(ROOT, 'prototypes', 'site-graph.html');
// the parser is the app's own (a development dependency of the frontend); with --root it is still taken from beside this script
const ts = createRequire(path.join(HERE, '..', 'frontend', 'package.json'))('typescript');

const LAZY = 'loads when first needed';
const TYPES = 'types only';
const problems = [];
const fail = (what) => problems.push(what);

/* ---------- the files ---------- */

const SRC = 'frontend/src';
const DOOR = 'worker/src/index.ts';
const READ = new Set();
{
  // read for what they import, drawn or not: a test's reach runs through the helpers it imports too
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = dir + '/' + e.name;
      if (e.isDirectory()) walk(rel);
      else if (/\.(ts|tsx|mjs|js|css)$/.test(rel) && !/\.d\.[cm]?ts$/.test(rel)) READ.add(rel);
    }
  };
  for (const dir of [SRC, 'worker/src', 'worker/test', 'worker/scripts', 'shared']) {
    if (!fs.existsSync(path.join(ROOT, dir))) { fail(`the folder ${dir}/ is not there; the map reads it`); continue; }
    walk(dir);
  }
  // the settings beside the code: the build, the test runner, the linters
  for (const dir of ['frontend', 'worker', 'e2e']) {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.isFile() && /\.(ts|mjs|js)$/.test(e.name)) READ.add(dir + '/' + e.name);
    }
  }
  for (const f of P.beside) if (/\.(ts|mjs|js|css)$/.test(f)) READ.add(f);
}
const isTest = (f) => /\.(test|spec)\.tsx?$/.test(f);
const TESTS = [...READ].filter(isTest).sort();
/** Drawn as parts: the app's code — not its tests, not its test helpers — and the files the wording names beside it. */
const PARTS = [...READ].filter((f) =>
  (/^(frontend\/src|worker\/src|shared)\/.+\.(ts|tsx|css)$/.test(f) && !isTest(f) && !f.startsWith(SRC + '/test/')) || /^worker\/scripts\/.+\.mjs$/.test(f),
).concat(P.beside).sort();
const PART = new Set(PARTS);

const TEXT = new Map(), PARSED = new Map();
const text = (f) => {
  if (!TEXT.has(f)) TEXT.set(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
  return TEXT.get(f);
};
const KIND = { '.tsx': ts.ScriptKind.TSX, '.mjs': ts.ScriptKind.JS, '.js': ts.ScriptKind.JS };
const PLAIN = /\.(css|jsonc|yml|html)$/;   // nothing imports anything from these: they are read, not parsed
function parse(f) {
  if (!PARSED.has(f)) PARSED.set(f, PLAIN.test(f) ? null : ts.createSourceFile(f, text(f), ts.ScriptTarget.Latest, true, KIND[path.extname(f)] ?? ts.ScriptKind.TS));
  return PARSED.get(f);
}
function walk(node, fn) { fn(node); ts.forEachChild(node, (c) => walk(c, fn)); }
const lines = (f) => { const t = text(f); return t.length ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0; };

/* ---------- imports ---------- */

/** Where a relative import leads. Null for a package; undefined for no file the map reads. */
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  for (const c of [base, base + '.ts', base + '.tsx', base + '.mjs', base + '/index.ts', base.replace(/\.(js|mjs)$/, '.ts'), base.replace(/\.js$/, '.tsx')]) {
    if (READ.has(c)) return c;
  }
  return undefined;
}
const IMPORTS = new Map();
/** Every import in `f`: { to, spec, type, dynamic }. A type import is gone before the code runs, but the file still depends on it. */
function imports(f) {
  if (IMPORTS.has(f)) return IMPORTS.get(f);
  const sf = parse(f), out = [];
  if (sf) {
    walk(sf, (n) => {
      if (ts.isImportDeclaration(n)) {
        const c = n.importClause;
        let value = !c;   // `import './x.css'`: nothing brought in but the module
        if (c && !c.isTypeOnly) {
          if (c.name) value = true;
          const b = c.namedBindings;
          if (b && (ts.isNamespaceImport(b) || b.elements.some((e) => !e.isTypeOnly))) value = true;
        }
        out.push({ spec: n.moduleSpecifier.text, type: !value, dynamic: false });
      } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
        const e = n.exportClause;
        out.push({ spec: n.moduleSpecifier.text, type: n.isTypeOnly || (!!e && ts.isNamedExports(e) && e.elements.every((x) => x.isTypeOnly)), dynamic: false });
      } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        // `import('x').Thing` written in a type is an ImportTypeNode, not a call: a call is a load
        const a = n.arguments[0];
        if (a && ts.isStringLiteralLike(a)) out.push({ spec: a.text, type: false, dynamic: true });
      }
    });
  }
  IMPORTS.set(f, out.map((i) => ({ ...i, to: resolve(f, i.spec) })));
  return IMPORTS.get(f);
}
for (const f of READ) {
  for (const i of imports(f)) if (i.to === undefined) fail(`${f} imports ${i.spec}, which is no file the map reads`);
}

/* ---------- the Worker's routes: which file answers each address ---------- */

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all'];
const joinUrl = (a, b) => ('/' + [a, b].join('/')).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
const HONO = new Map();   // file → { routes, mounts, exported, brought }
for (const f of PARTS) {
  if (!f.startsWith('worker/src/') || !f.endsWith('.ts')) continue;
  const sf = parse(f);
  const apps = new Set(), routes = [], mounts = [], exported = new Map(), brought = new Map();
  walk(sf, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isNewExpression(n.initializer) && n.initializer.expression.getText(sf) === 'Hono') {
      apps.add(n.name.text);
      const stmt = n.parent.parent;   // `export const features = new Hono()`: an app exported as it is made
      if (ts.isVariableStatement(stmt) && (stmt.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exported.set(n.name.text, n.name.text);
    }
    if (ts.isImportDeclaration(n) && n.importClause) {
      const file = resolve(f, n.moduleSpecifier.text), c = n.importClause;
      if (c.name) brought.set(c.name.text, { file, as: 'default' });
      const b = c.namedBindings;
      if (b && ts.isNamedImports(b)) for (const e of b.elements) brought.set(e.name.text, { file, as: (e.propertyName ?? e.name).text });
    }
    if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression) && apps.has(n.expression.text)) exported.set('default', n.expression.text);
    if (ts.isExportDeclaration(n) && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)) {
      for (const e of n.exportClause.elements) {
        const local = (e.propertyName ?? e.name).text;
        if (apps.has(local)) exported.set(e.name.text, local);
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const on = n.expression.expression, name = n.expression.name.text, a0 = n.arguments[0];
      if (!ts.isIdentifier(on) || !apps.has(on.text) || !a0 || !ts.isStringLiteralLike(a0)) return;
      if (METHODS.includes(name)) routes.push({ app: on.text, method: name.toUpperCase(), path: a0.text });
      else if (name === 'route' && n.arguments[1] && ts.isIdentifier(n.arguments[1])) mounts.push({ app: on.text, prefix: a0.text, child: n.arguments[1].text });
    }
  });
  HONO.set(f, { routes, mounts, exported, brought });
}
const ROUTES = [];
for (const [file, h] of HONO) {
  for (const r of h.routes) {
    let p = r.path, app = r.app;
    for (;;) {   // up through the mounts inside the file: `app.route('/products', products)`
      const m = h.mounts.find((x) => x.child === app);
      if (!m) break;
      p = joinUrl(m.prefix, p);
      app = m.app;
    }
    const as = [...h.exported].find(([, local]) => local === app)?.[0];
    // …and out through the front door: `app.route('/api/auth', authRoutes)`
    const door = HONO.get(DOOR);
    const outer = file === DOOR ? [{ prefix: '' }] : door.mounts.filter((m) => {
      const b = door.brought.get(m.child);
      return b?.file === file && b?.as === as;
    });
    if (!outer.length) fail(`${file}: ${r.method} ${r.path} is mounted nowhere the map can see`);
    for (const m of outer) ROUTES.push({ file, method: r.method, path: joinUrl(m.prefix, p) });
  }
}
const routesOf = (f) => ROUTES.filter((r) => r.file === f);
/** Does the route `pattern` answer the address `concrete`? In either, `:name` stands for one segment, of any value. */
function answers(pattern, concrete) {
  const ps = pattern.split('/').filter(Boolean), cs = concrete.split('/').filter(Boolean);
  for (let i = 0; i < ps.length; i++) {
    if (ps[i] === '*') return true;
    if (i >= cs.length || (!ps[i].startsWith(':') && ps[i] !== cs[i])) return false;
  }
  return ps.length === cs.length;
}

/* ---------- the API client: which function reaches which route file ---------- */

const API = new Map();   // function name → { address, verb }
{
  const sf = parse(SRC + '/api.ts');
  let client;
  walk(sf, (n) => { if (!client && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'api' && n.initializer && ts.isObjectLiteralExpression(n.initializer)) client = n.initializer; });
  if (!client) fail('api.ts no longer has `export const api = { … }`: its calls cannot be followed');
  else for (const m of client.properties) {
    const found = { address: '', verb: 'GET' };
    walk(m, (n) => {
      if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === 'method' && ts.isStringLiteral(n.initializer)) found.verb = n.initializer.text.toUpperCase();
      if (found.address || !(ts.isStringLiteralLike(n) || ts.isTemplateHead(n)) || !n.text.startsWith('/api/')) return;
      // a template address is read whole: each value the browser fills in is one segment, and what it glues itself to is cut away
      const raw = ts.isTemplateHead(n) ? n.text + n.parent.templateSpans.map((s) => '${' + s.expression.getText(sf) + '}' + s.literal.text).join('') : n.text;
      found.address = '/' + raw.split(/[?#]/)[0].split('/').filter(Boolean).map((s) => s.replace(/\$\{.*$/, '') || ':x').join('/');
    });
    const name = m.name?.getText(sf);
    if (!found.address) fail(`api.${name} asks for no /api/ address the map can read`);
    else API.set(name, found);
  }
}

/* ---------- the tables: the schema, and every file that names one ---------- */

/** The text of a string in the code; a template literal is read whole, each value the code fills in left out. */
const stringIn = (n) => (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text
  : ts.isTemplateHead(n) ? n.text + n.parent.templateSpans.map((s) => ' ' + s.literal.text).join('') : null);
const SCHEMA = new Map();   // table → created virtual
{
  const sf = parse('worker/src/migrate.ts');
  if (sf) walk(sf, (n) => {
    const sql = stringIn(n);
    if (sql) for (const m of sql.matchAll(/\bCREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`\[]?([A-Za-z_]\w*)/g)) SCHEMA.set(m[2], !!m[1]);
  });
}
// the tables a migration builds only to rename over the old one are gone by the time the app runs
for (const t of [...SCHEMA.keys()]) if (t.endsWith('_rebuild')) SCHEMA.delete(t);
// a statement, or a clause of one that the code joins to the rest later
const SQL_WORD = /^\s*\(?\s*(SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|REPLACE|PRAGMA|ATTACH|VACUUM|FROM|JOIN|LEFT|INNER|WHERE|ORDER|GROUP)\b/;
// what follows FROM, JOIN, INTO, UPDATE or TABLE when no table does: the rest of the statement
// (AFTER UPDATE OF names ON products, in a trigger: no table follows.)
const NOT_A_TABLE = /^(?:SELECT|FROM|WHERE|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|NATURAL|ON|USING|AS|ORDER|GROUP|BY|HAVING|LIMIT|OFFSET|UNION|EXCEPT|INTERSECT|DISTINCT|ALL|AND|OR|NOT|IN|IS|NULL|LIKE|BETWEEN|EXISTS|CASE|WHEN|THEN|ELSE|END|INSERT|INTO|VALUES|UPDATE|OF|SET|DELETE|CREATE|DROP|ALTER|TABLE|INDEX|TRIGGER|VIEW|IF|REPLACE|PRIMARY|KEY|UNIQUE|CHECK|DEFAULT|FOREIGN|REFERENCES|RETURNING|TEMP|TEMPORARY)$/;
const SQL_TABLE = /\b(FROM|JOIN|INTO|UPDATE|TABLE)\s+((?:(?:IF\s+(?:NOT\s+)?EXISTS|TEMP(?:ORARY)?|OR\s+\w+)\s+)*)["'`\[]?([A-Za-z_][A-Za-z0-9_]*)/g;
const USES = new Map();   // file → table → Set of labels
const uses = (file) => USES.get(file) ?? USES.set(file, new Map()).get(file);
for (const f of PARTS) {
  if (!(f.startsWith('worker/') || f.startsWith('shared/')) || !parse(f)) continue;
  const sf = parse(f);
  walk(sf, (n) => {
    const sql = stringIn(n);
    if (!sql || !SQL_WORD.test(sql)) return;
    for (const m of sql.matchAll(SQL_TABLE)) {
      const table = m[3];
      if (NOT_A_TABLE.test(table) || P.notTables[table]) continue;
      if (!SCHEMA.has(table)) { fail(`${f} names the table ${table}, which the schema does not create`); continue; }
      const labels = uses(f).get(table) ?? uses(f).set(table, new Set()).get(table);
      if (/\bCREATE\s+(?:VIRTUAL\s+)?TABLE\s*$/i.test(sql.slice(0, m.index))) labels.add('creates');
    }
  });
}
// the backup does not name the tables it copies: it asks the database for them, leaving out the ones it lists as not its own
{
  const f = 'worker/src/backup.ts', sf = parse(f);
  let left;
  if (sf) walk(sf, (n) => { if (!left && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'NOT_DUMPED' && n.initializer && ts.isObjectLiteralExpression(n.initializer)) left = n.initializer; });
  if (!left) fail('backup.ts no longer lists the tables it leaves out (NOT_DUMPED): its lines to the tables cannot be drawn');
  else {
    const skipped = new Set(left.properties.map((p) => p.name.getText(sf)));
    for (const table of SCHEMA.keys()) if (!skipped.has(table)) uses(f).set(table, (uses(f).get(table) ?? new Set()).add('dumps'));
  }
}
for (const table of Object.keys(P.notTables)) if (SCHEMA.has(table)) fail(`the wording leaves ${table} out of the map, but the schema creates it`);

/* ---------- the lines, as the code draws them (ends are files here; parts come later) ---------- */

const COUNTED = [];
const count = (e) => { if (!COUNTED.some((x) => x.f === e.f && x.t === e.t && x.k === e.k && (x.l ?? '') === (e.l ?? ''))) COUNTED.push(e); };
for (const f of PARTS) {
  for (const i of imports(f)) {
    // a stylesheet is not imported for what it exports: its line is drawn by hand, as a build
    if (!PART.has(i.to) || i.spec.endsWith('.css')) continue;
    count({ f, t: i.to, k: 'uses', ...(i.dynamic ? { l: LAZY } : i.type ? { l: TYPES } : {}) });
  }
}
// calls through the API client. The editor's panels and hooks ask through the session they are given, which is the client in an account
const RECEIVERS = ['api', 'apix', 'session'];
for (const f of PARTS) {
  if (!f.startsWith(SRC + '/') || !parse(f)) continue;
  const called = new Map();   // route file → Set of function names
  walk(parse(f), (n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    const on = n.expression.expression, name = n.expression.name.text;
    if (!ts.isIdentifier(on) || !RECEIVERS.includes(on.text) || !API.has(name)) return;
    const { address, verb } = API.get(name);
    const hit = ROUTES.filter((r) => r.path !== '/api/*' && (r.method === 'ALL' || r.method === verb) && answers(r.path, address));
    if (hit.length !== 1) { fail(`${f}: api.${name} (${verb} ${address}) is answered by ${hit.length} routes, not one`); return; }
    called.set(hit[0].file, (called.get(hit[0].file) ?? new Set()).add(name));
  });
  for (const [file, names] of called) count({ f, t: file, k: 'call', l: [...names].sort().join(', ') });
}
for (const [f, tables] of USES) {
  for (const [table, labels] of tables) count({ f, t: 'd1:' + table, k: 'data', ...(labels.size ? { l: [...labels].sort().join(', ') } : {}) });
}

if (arg('dump')) {   // what the code alone says, for checking the counting against an earlier reading
  fs.writeFileSync(arg('dump'), JSON.stringify({ counted: COUNTED, routes: ROUTES, schema: [...SCHEMA.keys()], api: [...API] }, null, 1) + '\n');
}

/* ---------- the tests: which reach each part ---------- */

const facts = {};
let testSets = null;
const testOf = {}, testCases = {};
if (flag('skip-tests')) Object.assign(facts, { feTests: 0, feFiles: 0, wkTests: 0, wkFiles: 0, e2e: 0 });
else {
  /** One suite as its own runner reports it: a test file → how many tests ran in it. */
  const suite = (dir, name) => {
    const report = path.join(os.tmpdir(), `site-graph-${name}.json`);
    try { execFileSync('npx', ['vitest', 'run', '--reporter=json', '--outputFile', report], { cwd: path.join(ROOT, dir), stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch { /* a failing test is still a test: the map says how many there are, not whether they pass */ }
    if (!fs.existsSync(report)) { fail(`the ${name} suite did not run, so its tests cannot be counted (run it once by hand to see why)`); return new Map(); }
    const out = new Map();
    let unfinished = 0, failed = 0;
    for (const file of JSON.parse(fs.readFileSync(report, 'utf8')).testResults) {
      const ran = file.assertionResults.filter((a) => a.type !== 'suite');
      if (file.status === 'failed' && !ran.length) unfinished++;   // its tests are none of the ones that were written
      failed += ran.filter((a) => a.status === 'failed').length;
      out.set(path.relative(ROOT, file.name), ran.length);
    }
    for (const t of TESTS.filter((x) => x.startsWith(dir + '/'))) if (!out.has(t)) fail(`${t} is in the code but not in the run of its suite`);
    if (unfinished) fail(`${name}: ${unfinished} test file${unfinished === 1 ? '' : 's'} did not finish, so their tests are not all counted`);
    if (failed) console.warn(`  (${name}: ${failed} test${failed === 1 ? '' : 's'} failed while being counted — counted all the same)`);
    return out;
  };
  const frontend = suite('frontend', 'frontend'), worker = suite('worker', 'worker');
  const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  // the journeys Playwright drives through the real Worker: one `test(…)` each, whatever it sits in
  const spec = parse('e2e/journeys.spec.ts');
  let journeys = 0;
  if (spec) walk(spec, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || n.expression.text !== 'test') return;
    for (let a = n.parent; a; a = a.parent) if (ts.isCallExpression(a) && ts.isIdentifier(a.expression) && a.expression.text === 'test') return;
    journeys++;
  });
  Object.assign(facts, { feTests: sum(frontend), feFiles: frontend.size, wkTests: sum(worker), wkFiles: worker.size, e2e: journeys });
  // what a test runs through: everything it imports, and everything those import — not what a type import names
  testSets = [];
  const reaching = new Map();
  for (const f of PARTS) {
    const by = TESTS.filter((t) => {
      if (!reaching.has(t)) {
        const seen = new Set(), queue = [t];
        while (queue.length) for (const i of imports(queue.pop())) if (i.to && !i.type && !seen.has(i.to)) { seen.add(i.to); queue.push(i.to); }
        reaching.set(t, seen);
      }
      return reaching.get(t).has(f);
    });
    if (!by.length) continue;
    let at = testSets.findIndex((set) => set.length === by.length && set.every((t, i) => t === by[i]));
    if (at < 0) at = testSets.push(by) - 1;
    testOf[f] = at;
    for (const t of by) testCases[t] = (frontend.get(t) ?? 0) + (worker.get(t) ?? 0);   // a test file belongs to one suite
  }
}
testSets ??= [];

/* ---------- what is true of the code as a whole ---------- */

{
  // what the editor may ask for — the API client in an account, the sandbox's stand-in without one — is a Pick of the client, one name a line
  const sf = parse(SRC + '/localStore.ts');
  walk(sf, (n) => {
    if (ts.isTypeAliasDeclaration(n) && n.name.text === 'EditorApi') {
      const picks = ts.isTypeReferenceNode(n.type) && n.type.typeArguments && n.type.typeArguments[1];
      const names = picks ? (ts.isUnionTypeNode(picks) ? picks.types : [picks]).filter(ts.isLiteralTypeNode).map((t) => t.literal.text) : [];
      for (const name of names) if (!API.has(name)) fail(`EditorApi picks api.${name}, which the client does not have`);
      facts.ed = names.length || null;
    }
  });
  if (facts.ed === undefined) fail('localStore.ts no longer says which calls the editor may make (EditorApi)');
  // the biggest files of the browser's code, as the note on size names them
  const big = PARTS.filter((f) => f.startsWith(SRC + '/') && /\.tsx?$/.test(f)).map((f) => [f, lines(f)]).sort((a, b) => b[1] - a[1]);
  const names = big.slice(0, 5).map(([f, n]) => `${path.basename(f)} (${n.toLocaleString('en-US')} lines)`);
  Object.assign(facts, {
    calls: API.size,
    top5Files: big.slice(0, 5).map(([f]) => f),
    top5: names.slice(0, -1).join(', ') + ' and ' + names.at(-1),
    bigShare: Math.round((big.slice(0, 5).reduce((s, [, n]) => s + n, 0) / big.reduce((s, [, n]) => s + n, 0)) * 100) + '%',
  });
}
const fill = (s) => s.replace(/\{(\w+)\}/g, (all, key) => {
  if (facts[key] === undefined || facts[key] === null || typeof facts[key] === 'object') fail(`{${key}} is written in the wording, but is not counted`);
  return String(facts[key]);
});

/* ---------- the map: the wording's parts, the counted lines ---------- */

const nodes = [], nodeOf = new Map(), fileOf = new Map();   // fileOf: a file → the part drawn for it
const add = (n) => {
  if (nodeOf.has(n.id)) { fail(`${n.id} is drawn twice`); return; }
  const file = PART.has(n.id) ? n.id : n.file ?? '';
  const node = { id: n.id, label: n.label ?? path.basename(n.id), layer: n.layer, parent: n.parent ?? null, summary: fill(n.summary), file, loc: PART.has(file) ? lines(file) : 0 };
  if (n.isGroup) node.isGroup = true;
  if (n.collapse) node.collapse = true;
  if (n.route) node.route = n.route;
  if (n.endpoints) node.endpoints = n.endpoints;
  nodes.push(node);
  nodeOf.set(n.id, node);
  if (file) fileOf.set(file, n.id);
};
for (const layer of P.layers) {
  for (const entry of P.layout[layer.id] ?? []) {
    if (!entry.members) { add({ ...entry, layer: layer.id }); continue; }
    add({ id: entry.id, label: entry.label, summary: entry.summary, layer: layer.id, isGroup: true, collapse: !entry.open });
    for (const m of entry.members) add({ ...m, layer: layer.id, parent: entry.id });
  }
}
for (const id of Object.keys(P.layout)) if (!P.layers.some((l) => l.id === id)) fail(`the wording lays out a layer ${id} that is not named`);
for (const n of nodes) if (n.file && !PART.has(n.file)) fail(`the map draws ${n.file} (${n.id}), which is no longer in the code`);
for (const f of PARTS) if (!fileOf.has(f)) fail(`no place on the map for ${f}`);
// every route the Worker answers is listed with its file, and nothing is listed that it does not answer
for (const n of nodes) {
  if (!n.endpoints) continue;
  const code = routesOf(n.file).map((r) => `${r.method} ${r.path}`).sort(), written = n.endpoints.map((e) => `${e[0]} ${e[1]}`).sort();
  for (const r of code) if (!written.includes(r)) fail(`${n.id} answers ${r}, which its endpoints do not list`);
  for (const r of written) if (!code.includes(r)) fail(`${n.id} lists ${r}, which it no longer answers`);
}
for (const [file, h] of HONO) if (h.routes.length && !nodeOf.get(fileOf.get(file))?.endpoints) fail(`${file} answers routes, but its endpoints are not written`);
// the tables drawn are the tables the schema creates
for (const t of SCHEMA.keys()) if (!nodeOf.has('d1:' + t)) fail(`the schema creates ${t}, which the map does not draw`);
for (const n of nodes) if (n.id.startsWith('d1:') && !SCHEMA.has(n.id.slice(3))) fail(`the map draws ${n.id}, which the schema does not create`);

const part = (file) => fileOf.get(file) ?? file;   // a line to a script ends at the part drawn for it, not at its file
const edges = P.edges.map((e) => ({ ...e }));
for (const e of COUNTED) {
  const line = { ...e, f: part(e.f), t: part(e.t) };
  if (!edges.some((x) => x.f === line.f && x.t === line.t && x.k === line.k && (x.l ?? '') === (line.l ?? ''))) edges.push(line);
}
for (const e of edges) for (const end of [e.f, e.t]) if (!nodeOf.has(end)) fail(`a line runs to ${end}, which is not on the map (${e.f} → ${e.t})`);
const notes = P.notes.map((n) => {
  const parts = typeof n.parts === 'string' ? facts[n.parts] ?? (fail(`note ${n.id} names “${n.parts}”, which is not counted`), []) : n.parts;
  for (const p of parts) if (!nodeOf.has(p)) fail(`note ${n.id} concerns ${p}, which is not on the map`);
  return { id: n.id, title: n.title, text: fill(n.text), parts };
});
for (const n of nodes) if (!n.label || /^(undefined|null)$/.test(n.label)) fail(`${n.id} has no name`);

const kinds = {};
for (const e of edges) kinds[e.k] = (kinds[e.k] ?? 0) + 1;
const said = `${nodes.filter((n) => !n.isGroup).length} parts · ${edges.length} connections (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')}) · ${notes.length} notes` +
  ` · tests: ${facts.feTests} in ${facts.feFiles} files (frontend), ${facts.wkTests} in ${facts.wkFiles} (Worker), ${facts.e2e} journeys`;
if (problems.length) {
  console.error(`\nThe map was not drawn. ${problems.length} thing${problems.length === 1 ? '' : 's'} the code and the wording do not agree on:\n`);
  for (const p of problems) console.error('  • ' + p);
  if (!flag('loose')) process.exit(1);
}

// the lines in a stable order, so that two readings of the same code read alike
const ORDER = { route: 0, build: 1, uses: 2, call: 3, data: 4, external: 5 };
edges.sort((a, b) => ORDER[a.k] - ORDER[b.k] || a.f.localeCompare(b.f) || a.t.localeCompare(b.t) || (a.l ?? '').localeCompare(b.l ?? ''));

const reading = { commit: '', date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), dirty: false };
if (!arg('root') && !arg('dump')) {
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();
  reading.commit = git('rev-parse', '--short', 'HEAD');
  reading.dirty = git('status', '--porcelain', '--', 'frontend', 'worker', 'shared', 'e2e', '.github', 'wrangler.jsonc') !== '';
}
const G = { layers: P.layers, nodes, edges, notes, tests: Object.fromEntries(Object.entries(testOf).map(([file, at]) => [part(file), at])), testSets, testCases, drawn: reading };
const payload = '  var G = ' + JSON.stringify(G) + ';';
if (arg('dump') || flag('loose')) { console.log(`counted, not drawn: ${said}`); process.exit(problems.length ? 1 : 0); }
if (!fs.existsSync(PAGE)) { console.error(`${PAGE} is not there to draw into`); process.exit(1); }

let html = fs.readFileSync(PAGE, 'utf8');
const swap = (re, to, what) => {
  const found = html.match(re);
  if (!found || found.length !== 1) { console.error(`${what}: expected exactly one place in site-graph.html to write it, found ${found ? found.length : 0}`); process.exit(1); }
  const differs = found[0] !== to;
  if (differs) html = html.replace(re, () => to);
  return differs;
};
const was = html.match(/^  var G = .*$/m)?.[0];
const changed = [
  swap(/^  var G = .*$/m, payload, 'the map'),
  swap(/<p id="tally">.*<\/p>/, `<p id="tally">${nodes.filter((n) => !n.isGroup).length} parts · ${edges.length} connections · counted from the code</p>`, 'the tally'),
  swap(/^ {2}Drawn from a read of the GroceryMapping repository .*$/m,
    `  Drawn from a read of the GroceryMapping repository (${reading.commit ? 'commit ' + reading.commit : 'no commit'}${reading.dirty ? ', with uncommitted changes' : ''}) on ${reading.date}.`, 'the header'),
];
if (flag('check')) {
  const old = JSON.parse(was.replace(/^  var G = /, '').replace(/;$/, ''));
  const ids = (g) => new Set(g.nodes.map((n) => n.id)), lines = (g) => new Set(g.edges.map((e) => [e.f, e.t, e.k, e.l ?? ''].join(' ')));
  const gone = (a, b) => [...a].filter((x) => !b.has(x));
  const out = [
    ...gone(ids(old), ids(G)).map((id) => `- ${id}`), ...gone(ids(G), ids(old)).map((id) => `+ ${id}`),
    ...gone(lines(old), lines(G)).map((l) => `- ${l}`), ...gone(lines(G), lines(old)).map((l) => `+ ${l}`),
    ...G.nodes.filter((n) => JSON.stringify(old.nodes.find((x) => x.id === n.id)) !== JSON.stringify(n)).map((n) => `~ ${n.id}`),
    ...(JSON.stringify(old.notes) === JSON.stringify(notes) ? [] : ['~ notes']),
    ...(JSON.stringify(old.tests) === JSON.stringify(testOf) ? [] : ['~ tests']),
  ];
  const stale = changed.some(Boolean);
  console.log(stale ? `site-graph.html is out of date. The code says:\n  ${said}\nIt would differ in ${out.length} place${out.length === 1 ? '' : 's'}:\n  ${out.join('\n  ')}` : `site-graph.html is up to date: ${said}`);
  process.exit(stale ? 1 : 0);
}
fs.writeFileSync(PAGE, html);
console.log(`site-graph.html drawn. ${said}.`);
