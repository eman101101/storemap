/**
 * Error reporting on the runtime the Worker deploys to (wrangler's test
 * harness: a local workerd, real D1). A fault inside the Worker answers 500
 * as it always did — and its report still leaves afterwards, over the real
 * network stack, to a stand-in for the tracker on a local port.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startServer, type TestServer } from '../harness';
import { capture } from '../helpers/tracker';
import { __resetReportBudgetForTests } from '../../src/errors';

describe('error reporting, on the real runtime', () => {
  let sink: ReturnType<typeof capture>;
  let server: TestServer;

  beforeAll(async () => {
    __resetReportBudgetForTests();
    sink = capture();
    // the Worker is told where to report exactly as in production: a DSN in its environment
    server = await startServer({ SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42` });
  }, 120_000);
  afterAll(async () => {
    await server?.close();
    await sink.close();
  });

  it('a fault answers 500 as before, and is reported afterwards — kept alive past the response', async () => {
    // the stores table is gone: the page that reads it cannot be rendered
    await server.env.DB.prepare('DROP TABLE stores').run();

    const res = await server.fetch('/s/any-store?share=TOP-SECRET#x', { headers: { cookie: 'st_session=TOP-SESSION-TOKEN' } });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Internal Server Error' });

    await vi.waitFor(() => expect(sink.envelopes).toHaveLength(1), { timeout: 15_000 });
    const got = sink.envelopes[0];
    expect(got.method).toBe('POST');
    expect(got.url).toBe('/api/42/envelope/?sentry_key=public&sentry_version=7');
    expect(got.headers['content-type']).toBe('application/x-sentry-envelope');
    expect(got.headers['x-sentry-auth']).toBe('Sentry sentry_version=7, sentry_client=storemap-worker/1.0, sentry_key=public');

    const event = got.event;
    expect(got.lines).toHaveLength(2);
    expect(JSON.parse(got.lines[1])).toEqual({ type: 'event', content_type: 'application/json', length: got.payload.length });
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(event.platform).toBe('javascript');
    expect(event.logger).toBe('storemap.worker');
    expect(event.release).toBe('dev'); // the harness bakes no commit in: a deploy's --define does
    expect(event.environment).toBe('production');
    expect(event.request).toEqual({ url: '/s/any-store', method: 'GET' });
    expect(event.transaction).toBe('/s/*');
    expect(event.exception.values[0].type).toBe('Error');
    expect(event.exception.values[0].value).toMatch(/no such table: stores/);
    // the runtime's own stack: frames, oldest first
    expect(event.exception.values[0].stacktrace.frames.length).toBeGreaterThan(0);
    // nothing of what the request carried
    expect(sink.raw()).not.toContain('TOP-SECRET');
    expect(sink.raw()).not.toContain('TOP-SESSION-TOKEN');
    // (the Worker's own log line runs inside workerd, another process: the unit tests check it)
  });

  it('a refusal is still not news: an unknown API route is a 404, and nothing is reported', async () => {
    const res = await server.fetch('/api/nowhere');
    expect(res.status).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sink.envelopes).toHaveLength(1); // the one from before
  });
});
