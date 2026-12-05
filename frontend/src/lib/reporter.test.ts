/** Error reporting from the browser (lib/reporter.ts): the envelope that leaves, and what must never be in it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportClientError, installGlobalReporter, __resetReportBudgetForTests } from './reporter';

interface Frame {
  filename: string;
  lineno: number;
  colno: number;
  function?: string;
}
/** The event an envelope carries — the fields the tests read. */
interface Report {
  event_id: string;
  timestamp: number;
  platform: string;
  level: string;
  logger: string;
  release: string;
  environment: string;
  transaction?: string;
  request?: { url: string; method: string; headers: Record<string, string> };
  exception: { values: [{ type: string; value: string; stacktrace: { frames: Frame[] } }] };
  tags?: Record<string, string>;
  contexts?: { react?: { component_stack?: string } };
}
interface Sent {
  url: string;
  init: RequestInit;
  header: { event_id: string; sent_at: string; dsn: string };
  item: { type: string; content_type: string; length: number };
  /** The event, as the text that was sent. */
  payload: string;
  event: Report;
}

/** What one call to fetch carried, taken apart. */
function sent(call: unknown[]): Sent {
  const [url, init] = call as [string, RequestInit];
  const lines = String(init.body).split('\n');
  const payload = lines.slice(2).join('\n');
  return { url, init, header: JSON.parse(lines[0]), item: JSON.parse(lines[1]), payload, event: JSON.parse(payload) as Report };
}

const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

/** A stack as a browser prints it: the newest frame first. */
const NEWEST_FIRST = [
  'TypeError: nope',
  '    at ShelfDetail (https://item.place/assets/ShelfDetail-b1c2.js:1:2345)',
  '    at renderWithHooks (https://item.place/assets/index-9c1d.js:1:8841)',
  'firefoxStyle@https://item.place/assets/legacy-7d3e.js:3:4', // Firefox prints no "at"
  '    at a line that names no location at all',
];
const withStack = (stack: string) => {
  const err = new TypeError('nope');
  err.stack = stack;
  return err;
};

beforeEach(() => {
  __resetReportBudgetForTests();
  fetchMock.mockClear();
  errorLog.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('VITE_SENTRY_DSN', 'https://public@sentry.example.com/42');
  window.history.replaceState({}, '', '/dashboard');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('reportClientError — the envelope that leaves', () => {
  it('is posted, kept alive past the page, to the envelope endpoint of the DSN, as a Sentry envelope', async () => {
    await reportClientError(new Error('boom'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const got = sent(fetchMock.mock.calls[0]);
    expect(got.url).toBe('https://sentry.example.com/api/42/envelope/?sentry_key=public&sentry_version=7');
    expect(got.init.method).toBe('POST');
    // the user may close the tab any moment: an ordinary fetch would be dropped
    expect(got.init.keepalive).toBe(true);
    expect(got.init.headers).toEqual({
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': 'Sentry sentry_version=7, sentry_client=storemap-spa/1.0, sentry_key=public',
    });
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('has three parts: a header, an item header whose length is the real byte count of the event, and the event', async () => {
    await reportClientError(new Error('Größe überträgt — 失敗'));
    const got = sent(fetchMock.mock.calls[0]);
    expect(String(got.init.body).split('\n')).toHaveLength(3);
    expect(got.header.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(Number.isNaN(Date.parse(got.header.sent_at))).toBe(false);
    expect(got.header.dsn).toBe('https://public@sentry.example.com/42');
    expect(got.item).toEqual({ type: 'event', content_type: 'application/json', length: new TextEncoder().encode(got.payload).length });
    expect(new TextEncoder().encode(got.payload).length).toBeGreaterThan(got.payload.length);
    expect(got.event.event_id).toBe(got.header.event_id);
  });

  it('says what it is, which build it ran on, and where in the site it happened', async () => {
    window.history.replaceState({}, '', '/stores?utm=TOP-CAMPAIGN#TOP-FRAGMENT');
    await reportClientError(new Error('boom'));
    const event = sent(fetchMock.mock.calls[0]).event;
    expect(event.platform).toBe('javascript');
    expect(event.level).toBe('error');
    expect(event.logger).toBe('storemap.spa');
    expect(event.release).toBe('dev'); // nothing baked the commit in here: vite.config.ts does, in a build
    expect(event.environment).toBe('development'); // import.meta.env.PROD decides, as the rest of the app does
    expect(event.timestamp).toBeLessThan(10_000_000_000); // seconds, not milliseconds
    // the address without its query and fragment — and the browser, so the tracker can name it
    expect(event.request).toEqual({ url: '/stores', method: 'GET', headers: { 'User-Agent': navigator.userAgent } });
    expect(event.transaction).toBe('/stores');
    expect(event.exception.values).toEqual([{ type: 'Error', value: 'boom', stacktrace: { frames: expect.any(Array) } }]);
  });

  it('names the component a boundary caught the error in, and carries the tree that was rendering', async () => {
    const componentStack = '\n    at ShelfDetail (https://item.place/assets/ShelfDetail-b1c2.js:1:2)\n    at ErrorBoundary (https://item.place/assets/index-9c1d.js:1:2)';
    await reportClientError(new Error('boom'), { component: 'ShelfDetail', componentStack, tags: { source: 'error-boundary' } });
    const event = sent(fetchMock.mock.calls[0]).event;
    expect(event.tags).toEqual({ component: 'ShelfDetail', source: 'error-boundary' });
    expect(event.contexts).toEqual({ react: { component_stack: componentStack } });
  });

  it('lists the frames oldest first, each one parsed, and drops the lines that name no location', async () => {
    await reportClientError(withStack(NEWEST_FIRST.join('\n')));
    expect(sent(fetchMock.mock.calls[0]).event.exception.values[0].stacktrace.frames).toEqual([
      { filename: 'https://item.place/assets/legacy-7d3e.js', lineno: 3, colno: 4, function: 'firefoxStyle' },
      { filename: 'https://item.place/assets/index-9c1d.js', lineno: 1, colno: 8841, function: 'renderWithHooks' },
      { filename: 'https://item.place/assets/ShelfDetail-b1c2.js', lineno: 1, colno: 2345, function: 'ShelfDetail' },
    ]);
  });

  it('reports a rejection reason that is not an Error, without frames to invent', async () => {
    await reportClientError({ reason: 'offline' }, { tags: { source: 'unhandledrejection' } });
    const event = sent(fetchMock.mock.calls[0]).event;
    expect(event.exception.values[0]).toMatchObject({ type: 'Error', stacktrace: { frames: [] } });
    expect(event.tags).toEqual({ source: 'unhandledrejection' });
  });

  it('sends at most 20 reports a minute: the 21st on are dropped, with one line saying so', async () => {
    for (let i = 0; i < 60; i += 1) await reportClientError(new Error(`bug ${i}`), { tags: { n: String(i) } });
    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(sent(fetchMock.mock.calls[19]).event.tags).toEqual({ n: '19' });
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0][0])).toMatch(/dropping.*20 .* a minute/);
  });
});

describe('reportClientError — what must never leave the browser', () => {
  /** Everything that left, headers included, as one string. */
  const allSent = () => fetchMock.mock.calls.map((call) => `${call[0]} ${JSON.stringify(call[1]?.headers)} ${String(call[1]?.body)}`).join('\n');

  it('never sends the query string or the fragment of the address', async () => {
    // where the sign-in sends somebody back to travels in the query: it can name the invite page
    window.history.replaceState({}, '', '/login?next=%2Finvite%2FTOP-INVITE-TOKEN#access_token=TOP-ACCESS');
    await reportClientError(new Error('boom'));
    expect(sent(fetchMock.mock.calls[0]).event.request?.url).toBe('/login');
    expect(allSent()).not.toContain('TOP-INVITE-TOKEN');
    expect(allSent()).not.toContain('TOP-ACCESS');
  });

  it('never sends the invitation token the invite page is opened with', async () => {
    // the one page whose address is a secret: whoever holds the token can accept the invitation
    window.history.replaceState({}, '', '/invite/TOP-INVITE-TOKEN');
    await reportClientError(new Error('boom'));
    expect(sent(fetchMock.mock.calls[0]).event.request?.url).toBe('/invite/[token]');
    expect(sent(fetchMock.mock.calls[0]).event.transaction).toBe('/invite/[token]');
    expect(allSent()).not.toContain('TOP-INVITE-TOKEN');
  });

  it('replaces an email address, wherever it is, with [email]', async () => {
    await reportClientError(new Error('No account for First.Last+tag@sub.example.co.uk here'), { component: 'Login', tags: { note: 'ops@example.org' } });
    const event = sent(fetchMock.mock.calls[0]).event;
    expect(event.exception.values[0].value).toBe('No account for [email] here');
    expect(event.tags).toEqual({ component: 'Login', note: '[email]' });
    // no address survives anywhere in the event, stack frames included. The DSN
    // line, outside the event, carries the key's @ by design.
    expect(sent(fetchMock.mock.calls[0]).payload).not.toMatch(/[^\s"\\/]+@[\w.-]+\.[a-z]{2,}/i);
  });

  it('does not send an IP address that ended up in a message, v4 or v6', async () => {
    await reportClientError(new Error('connect 203.0.113.7 and 2001:db8::1 and ::ffff:192.0.2.128 failed'));
    expect(sent(fetchMock.mock.calls[0]).event.exception.values[0].value).toBe('connect [ip] and [ip] and [ip] failed');
  });

  it('takes the query off a URL inside a message', async () => {
    await reportClientError(new Error('fetch https://item.place/api/public/stores/mart?key=TOP-KEY failed'));
    expect(sent(fetchMock.mock.calls[0]).event.exception.values[0].value).toBe('fetch https://item.place/api/public/stores/mart failed');
    expect(allSent()).not.toContain('TOP-KEY');
  });

  it('leaves a message alone', async () => {
    const message = 'NetworkError when attempting to fetch resource. at 12:30:45 (https://example.com/docs/errors)';
    await reportClientError(new Error(message));
    expect(sent(fetchMock.mock.calls[0]).event.exception.values[0].value).toBe(message);
  });
});

describe('reportClientError — nothing configured, nothing sent', () => {
  it('sends nothing without a DSN, and does not throw', async () => {
    // an unset variable is undefined to Vite, and '' when it is set to nothing
    for (const empty of [undefined, '']) {
      vi.stubEnv('VITE_SENTRY_DSN', empty);
      await expect(reportClientError(new Error('boom'))).resolves.toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('sends nothing for a DSN that does not parse as one', async () => {
    for (const dsn of ['not a url', 'https://item.place/42', 'ftp://public@sentry.example.com/42', 'https://public@sentry.example.com']) {
      vi.stubEnv('VITE_SENTRY_DSN', dsn);
      await expect(reportClientError(new Error('boom'))).resolves.toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
  });
});

describe('reportClientError — it must never be the second thing that goes wrong', () => {
  it('logs a fetch that failed once, and is done', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(reportClientError(new Error('boom'))).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(String(errorLog.mock.calls[0][0])).toMatch(/reportClientError.*not sent/);
  });

  it('logs a tracker that refused the report, and is done', async () => {
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 429 }));
    await expect(reportClientError(new Error('boom'))).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0].map(String).join(' ')).toMatch(/not sent.*HTTP 429/);
  });
});

describe('installGlobalReporter — what nobody caught', () => {
  let uninstall: () => void;

  /** A script error reaching the window, as the browser raises it. (jsdom counts an uncanceled one as uncaught, which fails the run.) */
  function scriptError(error: Error | undefined, message = error?.message ?? '') {
    window.addEventListener('error', (event) => event.preventDefault(), { once: true });
    window.dispatchEvent(new ErrorEvent('error', { error, message }));
  }

  beforeEach(() => {
    uninstall = installGlobalReporter();
  });
  afterEach(() => uninstall());

  it('reports an uncaught script error', async () => {
    const err = new TypeError('boom');
    scriptError(err);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const event = sent(fetchMock.mock.calls[0]).event;
    expect(event.tags).toEqual({ source: 'window.error' });
    expect(event.exception.values[0]).toMatchObject({ type: 'TypeError', value: 'boom' });
  });

  it('reports an unhandled promise rejection, whatever its reason', async () => {
    const err = new Error('nobody awaited me');
    const event = new Event('unhandledrejection') as Event & { reason: unknown };
    event.reason = err;
    window.dispatchEvent(event);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const report = sent(fetchMock.mock.calls[0]).event;
    expect(report.tags).toEqual({ source: 'unhandledrejection' });
    expect(report.exception.values[0]).toMatchObject({ type: 'Error', value: 'nobody awaited me' });
  });

  it('reports a script from another origin, which says nothing but that it failed', async () => {
    // the browser hands over "Script error." with no error object for a script it did not load itself
    scriptError(undefined, 'Script error.');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent(fetchMock.mock.calls[0]).event.exception.values[0]).toMatchObject({ value: 'Script error.', stacktrace: { frames: [] } });
  });

  it('ignores an error event that carries nothing to report', async () => {
    // an image or a stylesheet that failed to load arrives as an error event with no error in it
    window.dispatchEvent(new Event('error'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops listening once uninstalled', async () => {
    uninstall();
    scriptError(new Error('late'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
