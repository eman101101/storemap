/**
 * A job that throws in the hourly cron has no caller to see it, and nothing
 * but a platform log to say so. It is reported — under the cron it ran — and
 * still thrown, so the platform keeps counting the failure as it always did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { startApi, type Api } from './helpers/api';
import { capture } from './helpers/tracker';
import { __resetReportBudgetForTests } from '../src/errors';

// The hourly jobs end with a backup (src/backup.ts, which has its own tests)
// and it needs a real bucket. The newest one is fresh here, so that job has
// nothing to do and this file stays about what the cron reports.
vi.mock('../src/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/backup')>();
  return { ...actual, newestBackup: async () => ({ key: 'backups/fresh.sql.gz', takenAt: new Date(), uploaded: new Date() }) };
});

const HOURLY = { cron: '0 * * * *', scheduledTime: new Date('2026-12-05T09:00:00Z'), noRetry() {} } as unknown as ScheduledController;

/** What the runtime hands a scheduled handler: the report is told what to wait for. */
function runtime() {
  const kept: Promise<unknown>[] = [];
  const ctx = { waitUntil: (pending: Promise<unknown>) => { kept.push(pending); }, passThroughOnException() {} } as unknown as ExecutionContext;
  return { ctx, settled: () => Promise.all(kept) };
}

/** The sessions table is gone — the job that drops expired sessions cannot run. */
const sessionsGone = (api: Api) => api.env.DB.prepare('DROP TABLE sessions').run();

describe('a job that throws in the cron is reported', () => {
  let sink: ReturnType<typeof capture>;
  let api: Api;

  beforeEach(async () => {
    __resetReportBudgetForTests();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sink = capture();
    api = await startApi({ SENTRY_DSN: `http://public@127.0.0.1:${await sink.listen()}/42` });
    // the bootstrap has run for this isolate: nothing recreates the table the test drops
    expect((await api.anon.fetch('/api/health')).status).toBe(200);
  });
  afterEach(async () => {
    api.close();
    await sink.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is reported under its cron, with no request to describe — and still thrown', async () => {
    await sessionsGone(api);
    const { ctx, settled } = runtime();

    await expect(worker.scheduled(HOURLY, api.env, ctx)).rejects.toThrow(/no such table: sessions/);
    await settled();

    expect(sink.envelopes).toHaveLength(1);
    const event = sink.envelopes[0].event;
    expect(event.tags).toEqual({ job: 'cron', cron: '0 * * * *' });
    expect(event.transaction).toBe('cron');
    expect(event.request).toBeUndefined(); // there was no request
    expect(event.user).toBeUndefined();
    expect(event.exception.values[0]).toMatchObject({ type: 'Error' });
    expect(event.exception.values[0].value).toMatch(/no such table: sessions/);
    // the runtime's own log of the failure is the one there always was
    expect(console.error).not.toHaveBeenCalled();
  });

  it('a cron that runs clean is not news', async () => {
    const { ctx, settled } = runtime();
    await expect(worker.scheduled(HOURLY, api.env, ctx)).resolves.toBeUndefined();
    await settled();
    expect(sink.envelopes).toHaveLength(0);
  });

  it('with no DSN configured the failure is thrown exactly as before, and nothing is sent', async () => {
    // no DSN in this env, and no way out: every fetch is recorded and answered with a refusal
    const network = vi.fn();
    vi.stubGlobal('fetch', network);
    api = await startApi();
    await sessionsGone(api);
    const { ctx, settled } = runtime();

    await expect(worker.scheduled(HOURLY, api.env, ctx)).rejects.toThrow(/no such table: sessions/);
    await settled();
    expect(network).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });
});
