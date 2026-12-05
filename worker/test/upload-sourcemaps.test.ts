/**
 * The source-map upload (scripts/upload-sourcemaps.mjs) against a stand-in for
 * the tracker's API on a local port: the release is made (or found to exist),
 * every file is posted as multipart under the name the tracker will look a
 * frame up by, and the operator is told exactly what to compare with the
 * release's artifacts.
 */
// @ts-expect-error — Node's http types are not in the worker's tsconfig; tests run under Node
import http from 'node:http';
// @ts-expect-error — Node's fs types are not in the worker's tsconfig; tests run under Node
import fs from 'node:fs';
// @ts-expect-error — Node's os types are not in the worker's tsconfig; tests run under Node
import os from 'node:os';
// @ts-expect-error — Node's path types are not in the worker's tsconfig; tests run under Node
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiBase, artifactName, uploadSourceMaps, main } from '../scripts/upload-sourcemaps.mjs';

/** What the stand-in reads off Node's request and response, typed by hand. */
interface Incoming {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  setEncoding(encoding: string): void;
  on(event: 'data', listener: (chunk: string) => void): void;
  on(event: 'end', listener: () => void): void;
}
interface Outgoing {
  writeHead(status: number, headers: Record<string, string>): void;
  end(body: string): void;
}
interface Seen {
  method: string;
  url: string;
  auth: string;
  type: string;
  body: string;
}
interface Part {
  name: string;
  filename?: string;
  value: string;
}

/** The parts of a multipart/form-data body, split on its boundary. */
function parts(body: string, type: string): Part[] {
  const boundary = /boundary=(.+)$/.exec(type)?.[1];
  if (!boundary) return [];
  return body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((raw) => {
      const [head, ...rest] = raw.replace(/^\r\n/, '').split('\r\n\r\n');
      return {
        name: /name="([^"]*)"/.exec(head)?.[1] ?? '',
        filename: /filename="([^"]*)"/.exec(head)?.[1],
        value: rest.join('\r\n\r\n').replace(/\r\n$/, ''),
      };
    });
}

/** The tracker's API, standing in for Sentry's or GlitchTip's: it records, and answers as `answers` says. */
function api(answers: { release?: [number, string]; file?: Record<string, [number, string]> } = {}) {
  const seen: Seen[] = [];
  const server: { listen(port: number, host: string, onListening: () => void): void; close(onClosed: () => void): void; address(): { port: number } } =
    http.createServer((req: Incoming, res: Outgoing) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => { body += chunk; });
      req.on('end', () => {
        const url = String(req.url);
        const type = String(req.headers['content-type']);
        const auth = String(req.headers.authorization);
        seen.push({ method: String(req.method), url, auth, type, body });
        const reply = ([status, text]: [number, string]) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(text);
        };
        if (req.method === 'POST' && url === '/api/0/organizations/the-org/releases/') return reply(answers.release ?? [201, '{"version":"r1"}']);
        const upload = /^\/api\/0\/projects\/the-org\/the-project\/releases\/[^/]+\/files\/$/.exec(url);
        if (req.method === 'POST' && upload) {
          const name = parts(body, type).find((part) => part.name === 'name')?.value ?? '';
          return reply(answers.file?.[name] ?? [201, '{"name":"' + name + '"}']);
        }
        return reply([404, '{"detail":"no stub for ' + req.method + ' ' + url + '"}']);
      });
    });
  return {
    seen,
    listen: () => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let work = '';
const write = (relative: string, content = 'x'.repeat(40)) => {
  const file = path.join(work, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};

beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'storemap-maps-'));
  // a built site (its maps are served from its root) and a bundled Worker script (served by no web root)
  write('site/index.html');
  write('site/assets/app.js');
  write('site/assets/app.js.map', '{"version":3,"sources":["../src/app.ts"]}');
  write('site/assets/chunk.css.map', '{"version":3}');
  write('bundle/index.js', 'export default {}');
  write('bundle/index.js.map', '{"version":3,"sources":["../src/index.ts"]}');
  write('bundle/README.md', 'wrangler writes this');
});
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

let stub: ReturnType<typeof api>;
let port: number;
let logs: string[];
const quiet = vi.spyOn(console, 'log').mockImplementation(() => {});
const warn = vi.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(async () => {
  stub = api();
  port = await stub.listen();
  logs = [];
  quiet.mockClear();
  warn.mockClear();
});
afterEach(async () => {
  await stub.close();
});

const credentials = { token: 'TOP-TOKEN', org: 'the-org', project: 'the-project' };

describe('upload-sourcemaps — where it talks to', () => {
  it('finds the API behind a sentry.io DSN, and behind any other host uses that host itself', () => {
    expect(apiBase('https://public@o123.ingest.sentry.io/42')).toBe('https://sentry.io');
    expect(apiBase('https://public@o123.ingest.us.sentry.io/42')).toBe('https://sentry.io');
    expect(apiBase('https://public@o123.ingest.de.sentry.io/42')).toBe('https://de.sentry.io');
    expect(apiBase('https://public@glitchtip.example.com/7')).toBe('https://glitchtip.example.com');
    expect(apiBase(`http://public@127.0.0.1:${port}/7`)).toBe(`http://127.0.0.1:${port}`);
  });

  it('says so, rather than guessing, when the DSN is not one', () => {
    expect(() => apiBase('https://sentry.io/42')).toThrow(/not a DSN/);
  });
});

describe('upload-sourcemaps — the name a frame is looked up by', () => {
  it("is the file's path under the site's root, with ~/ for the scheme and host", () => {
    expect(artifactName(path.join(work, 'site/assets/app.js.map'))).toBe('~/assets/app.js.map');
  });

  it('is the bare file name for a script no web root serves (the Worker bundle)', () => {
    expect(artifactName(path.join(work, 'bundle/index.js'))).toBe('~/index.js');
    expect(artifactName(path.join(work, 'bundle/index.js.map'))).toBe('~/index.js.map');
  });
});

describe('upload-sourcemaps — what it posts', () => {
  it('makes the release for the project first, then posts every file as multipart with the token', async () => {
    // a directory (its maps), and two files named one by one: the Worker's bundle and its map
    const result = await uploadSourceMaps({
      ...credentials,
      dsn: `http://public@127.0.0.1:${port}/7`,
      release: 'abc123',
      paths: [path.join(work, 'site/assets'), path.join(work, 'bundle/index.js'), path.join(work, 'bundle/index.js.map')],
      log: (line: string) => logs.push(line),
    });

    expect(result.release).toBe('abc123');
    expect(result.created).toBe(true);
    expect(stub.seen).toHaveLength(5);

    const [release, ...files] = stub.seen;
    expect(release).toMatchObject({ method: 'POST', url: '/api/0/organizations/the-org/releases/', auth: 'Bearer TOP-TOKEN' });
    expect(release.type).toBe('application/json');
    expect(JSON.parse(release.body)).toEqual({ version: 'abc123', projects: ['the-project'] });

    for (const file of files) {
      expect(file.url).toBe('/api/0/projects/the-org/the-project/releases/abc123/files/');
      expect(file.auth).toBe('Bearer TOP-TOKEN');
      expect(file.type).toMatch(/^multipart\/form-data; boundary=/);
    }
    // each upload, by the name it was filed under
    const posted = new Map(
      files.map((file) => {
        const form = parts(file.body, file.type);
        return [form.find((part) => part.name === 'name')?.value ?? '', form.find((part) => part.name === 'file')];
      })
    );
    expect([...posted.keys()].sort()).toEqual(['~/assets/app.js.map', '~/assets/chunk.css.map', '~/index.js', '~/index.js.map']);
    expect(posted.get('~/assets/app.js.map')?.value).toBe('{"version":3,"sources":["../src/app.ts"]}');
    expect(posted.get('~/index.js')?.value).toBe('export default {}');
    expect(posted.get('~/index.js.map')?.value).toBe('{"version":3,"sources":["../src/index.ts"]}');
    // the map, not the script beside it — and not the README wrangler leaves
    expect(posted.has('~/assets/app.js')).toBe(false);
    expect([...posted.keys()].some((name) => /README/.test(name))).toBe(false);
    for (const file of posted.values()) expect(file?.filename).toBeTruthy();
    expect(result.files.map((f) => f.name).sort()).toEqual(['~/assets/app.js.map', '~/assets/chunk.css.map', '~/index.js', '~/index.js.map']);
  });

  it('takes a release that already exists, and a file that is already on it, as done', async () => {
    await stub.close();
    stub = api({ release: [400, 'Release with this version already exists'], file: { '~/assets/app.js.map': [400, 'File already exists'] } });
    port = await stub.listen();
    const result = await uploadSourceMaps({ ...credentials, dsn: `http://public@127.0.0.1:${port}/7`, release: 'abc123', paths: [path.join(work, 'site/assets/app.js.map')], log: (line: string) => logs.push(line) });
    expect(result.created).toBe(false);
    expect(stub.seen).toHaveLength(2);
    expect(logs.join('\n')).toMatch(/already existed/);
    expect(logs.join('\n')).toMatch(/already on the release/);
  });

  it('goes to the API base it is told to, when the DSN host does not say', async () => {
    await uploadSourceMaps({ ...credentials, dsn: 'https://public@o1.ingest.sentry.io/7', baseUrl: `http://127.0.0.1:${port}`, release: 'abc123', paths: [path.join(work, 'site/assets/app.js.map')] });
    expect(stub.seen[0].url).toBe('/api/0/organizations/the-org/releases/');
  });

  it('refuses to start without what it needs, naming it, and sends nothing', async () => {
    const whole = { ...credentials, dsn: `http://public@127.0.0.1:${port}/7`, release: 'abc123', paths: [path.join(work, 'site/assets/app.js.map')] };
    for (const missing of ['token', 'org', 'project', 'release', 'paths', 'dsn']) {
      const partial: Record<string, unknown> = { ...whole };
      delete partial[missing];
      await expect(uploadSourceMaps(partial as typeof whole), missing).rejects.toThrow(new RegExp(missing === 'paths' ? 'no files' : missing, 'i'));
    }
    await expect(uploadSourceMaps({ ...whole, dsn: 'https://sentry.io/7' })).rejects.toThrow(/not a DSN/);
    await expect(uploadSourceMaps({ ...whole, paths: [path.join(work, 'nowhere')] })).rejects.toThrow(/nowhere/);
    expect(stub.seen).toHaveLength(0);
  });

  it('stops at the first answer that is not a success, quoting it', async () => {
    await stub.close();
    stub = api({ release: [403, '{"detail":"You do not have the project:releases permission."}'] });
    port = await stub.listen();
    await expect(uploadSourceMaps({ ...credentials, dsn: `http://public@127.0.0.1:${port}/7`, release: 'abc123', paths: [path.join(work, 'site/assets/app.js.map')] })).rejects.toThrow(/403.*project:releases/);
    expect(stub.seen).toHaveLength(1);
  });
});

describe('upload-sourcemaps — what the operator is told', () => {
  it('prints the release, the API it talked to, and every file as the tracker names it', async () => {
    await uploadSourceMaps({ ...credentials, dsn: `http://public@127.0.0.1:${port}/7`, release: 'abc123', paths: [path.join(work, 'site/assets'), path.join(work, 'bundle/index.js.map')], log: (line: string) => logs.push(line) });
    const said = logs.join('\n');
    expect(said).toMatch(/release abc123/i);
    expect(said).toContain('http://127.0.0.1:' + port);
    for (const name of ['~/assets/app.js.map', '~/assets/chunk.css.map', '~/index.js.map']) expect(said).toContain(name);
    // the path on this machine, next to the name: that is what gets compared
    expect(said).toContain(path.join(work, 'site/assets/app.js.map'));
    // and where to look
    expect(said).toMatch(/Releases.*Artifacts/i);
  });
});

describe('upload-sourcemaps — the command line', () => {
  const env = { SENTRY_AUTH_TOKEN: 'TOP-TOKEN', SENTRY_ORG: 'the-org', SENTRY_PROJECT: 'the-project', SENTRY_DSN: `http://public@127.0.0.1:${port}/7` };

  it('takes the release and the paths from the command line, the rest from the environment', async () => {
    const code = await main(['--release', 'abc123', path.join(work, 'site/assets/app.js.map')], { ...env, SENTRY_DSN: `http://public@127.0.0.1:${port}/7` }, { log: (line: string) => logs.push(line), error: (line: string) => logs.push(line) });
    expect(code).toBe(0);
    expect(stub.seen.map((s) => s.url)).toEqual(['/api/0/organizations/the-org/releases/', '/api/0/projects/the-org/the-project/releases/abc123/files/']);
    expect(parts(stub.seen[1].body, stub.seen[1].type).find((p) => p.name === 'name')?.value).toBe('~/assets/app.js.map');
  });

  it('--dsn comes ahead of SENTRY_DSN', async () => {
    const other = api();
    const otherPort = await other.listen();
    try {
      const code = await main(['--dsn', `http://public@127.0.0.1:${otherPort}/7`, '--release', 'abc123', path.join(work, 'site/assets/app.js.map')], { ...env, SENTRY_DSN: `http://public@127.0.0.1:${port}/7` });
      expect(code).toBe(0);
      expect(stub.seen).toHaveLength(0);
      expect(other.seen).toHaveLength(2);
    } finally {
      await other.close();
    }
  });

  it('explains what is missing and exits 1, sending nothing', async () => {
    const said: string[] = [];
    expect(await main(['--release', 'abc123', path.join(work, 'site/assets/app.js.map')], { ...env, SENTRY_AUTH_TOKEN: '' }, { log: (line: string) => said.push(line), error: (line: string) => said.push(line) })).toBe(1);
    expect(said.join('\n')).toMatch(/SENTRY_AUTH_TOKEN/);
    expect(await main([], env, { log: (line: string) => said.push(line), error: (line: string) => said.push(line) })).toBe(1);
    expect(said.join('\n')).toMatch(/--release/);
    // --help says how, and is not a failure
    expect(await main(['--release', 'abc123', '--help'], env, { log: (line: string) => said.push(line), error: (line: string) => said.push(line) })).toBe(0);
    expect(said.join('\n')).toMatch(/Usage/i);
    expect(stub.seen).toHaveLength(0);
  });

  it('exits 1 when the tracker refuses, and says what it answered', async () => {
    await stub.close();
    stub = api({ release: [401, '{"detail":"Invalid token"}'] });
    port = await stub.listen();
    const said: string[] = [];
    expect(await main(['--release', 'abc123', path.join(work, 'site/assets/app.js.map')], { ...env, SENTRY_DSN: `http://public@127.0.0.1:${port}/7` }, { log: (line: string) => said.push(line), error: (line: string) => said.push(line) })).toBe(1);
    expect(said.join('\n')).toMatch(/401.*Invalid token/);
  });
});
