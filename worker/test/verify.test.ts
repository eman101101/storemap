/**
 * Store ownership verification (src/verify.ts): the address check that stands
 * between an owner-typed website and a fetch, the meta-tag and DNS-TXT proofs,
 * and the redirects in between. No test reaches the internet: setVerifyFetch
 * hands the module a stand-in for all of it — pages by URL, DNS answers by
 * name — which also records everything the module asked for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPrivateIp, newVerifyToken, normalizeWebsite, setVerifyFetch, verifyDns, verifyWebsite } from '../src/verify';

/** Where the module sends its DNS lookups: Cloudflare's resolver, over HTTPS. */
const DOH = 'https://cloudflare-dns.com/dns-query';
const TOKEN = 'T0ken_of_the_store';
const A_PUBLIC = '93.184.216.34';

/** A page the stand-in serves. `body` as a function is made afresh per request: a stream is read once. */
interface Page {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

interface Internet {
  /** Pages by exact URL; one not listed answers 404. */
  pages?: Record<string, Page>;
  /** A records by name; a name not listed resolves to nothing. */
  A?: Record<string, string[]>;
  /** TXT records by name, as a resolver writes them (each in quotes). */
  TXT?: Record<string, string[]>;
  /** Set, and every page fails to be fetched with this error — the lookups still answer. */
  pageError?: Error;
}

/** The internet as far as the module is concerned: it answers `net`, and notes every call. */
function internet(net: Internet) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url: url.href, init });
    if (url.href.startsWith(`${DOH}?`)) {
      const records = (url.searchParams.get('type') === 'TXT' ? net.TXT : net.A)?.[url.searchParams.get('name') ?? ''];
      return new Response(JSON.stringify(records ? { Answer: records.map((data) => ({ data })) } : { Status: 3 }), { status: 200 });
    }
    if (net.pageError) throw net.pageError;
    const page = net.pages?.[url.href];
    if (!page) return new Response('no such page in this test', { status: 404 });
    const status = page.status ?? 200;
    const body = (typeof page.body === 'function' ? page.body() : (page.body ?? '')) as BodyInit;
    return new Response([204, 205, 304].includes(status) ? null : body, { status, headers: page.headers }); // a null-body status carries none
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    calls,
    /** The URLs of the pages asked for — the lookups left out. */
    pages: () => calls.filter((c) => !c.url.startsWith(DOH)).map((c) => new URL(c.url).pathname),
    /** The one lookup made of the resolver: its name and its type. */
    lookup: () => {
      const dns = new URL(calls.filter((c) => c.url.startsWith(DOH)).at(-1)?.url ?? DOH);
      return [dns.searchParams.get('name'), dns.searchParams.get('type')] as const;
    },
  };
}

/** The network as `net`, from here on. */
function online(net: Internet) {
  const line = internet(net);
  setVerifyFetch(line.fetchImpl);
  return line;
}

/** A redirect to `location`. */
const hop = (location: string, status = 302): Page => ({ status, headers: { location } });
/** A page carrying the verification meta tag, with its attributes `name` first. */
const tagged = (token = TOKEN) => `<html><head><meta name="storemap-verify" content="${token}"></head><body>${block()}</body></html>`;
const block = () => '<p>Welcome to the shop.</p>';
const SITE = { 'acme.example': [A_PUBLIC] };
const AT = 'https://acme.example/';

// the module keeps what it was given: give it the real fetch back for the next test
afterEach(() => setVerifyFetch(fetch));

describe('isPrivateIp', () => {
  it('refuses the ranges no verification fetch may reach', () => {
    for (const ip of [
      '10.0.0.1', '10.255.255.255', // private
      '172.16.0.1', '172.31.255.255',
      '192.168.0.1', '192.168.1.1',
      '127.0.0.1', '127.255.255.255', // loopback
      '169.254.169.254', '169.254.0.1', // link-local
      '100.64.0.1', '100.127.255.255', // shared address space
      '198.18.0.1', '198.19.255.255', // benchmarking
      '0.0.0.0', '0.1.2.3', // this network
      '224.0.0.1', '239.255.255.255', // multicast
      '240.0.0.1', '255.255.255.255', // reserved, broadcast
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('passes the public addresses, up to the edge of each refused range', () => {
    for (const ip of [
      '1.1.1.1', '8.8.8.8', A_PUBLIC,
      '9.255.255.255', '11.0.0.0',
      '126.255.255.255', '128.0.0.0',
      '169.253.255.255', '169.255.0.0',
      '172.15.255.255', '172.32.0.0',
      '192.167.255.255', '192.169.0.0',
      '198.17.255.255', '198.20.0.0',
      '223.255.255.255',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('refuses anything that is not a plain public IPv4 address — IPv6 outright', () => {
    for (const ip of ['::1', '2001:db8::1', '::ffff:93.184.216.34', 'fe80::1', '1.2.3', '1.2.3.4.5', 'abc', '256.1.1.1', '999.999.999.999', '']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });
});

describe('normalizeWebsite', () => {
  it('gives a bare host https://, and keeps where it points', () => {
    expect(normalizeWebsite('acme.example')?.href).toBe('https://acme.example/');
    expect(normalizeWebsite('acme.example/shop?q=1')?.href).toBe('https://acme.example/shop?q=1');
    expect(normalizeWebsite('http://acme.example:8080/x')?.href).toBe('http://acme.example:8080/x');
  });

  it('refuses another scheme outright — prefixing it would only disguise it', () => {
    for (const raw of ['ftp://acme.example/', 'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'https:acme.example']) {
      expect(normalizeWebsite(raw), raw).toBeNull();
    }
  });

  it('refuses a URL that carries credentials', () => {
    expect(normalizeWebsite('https://user:pass@acme.example/')).toBeNull();
    // it reads like acme.example, and goes to somebody else
    expect(normalizeWebsite('https://acme.example@evil.example/')).toBeNull();
  });

  it('refuses a private address written as a literal, however it is spelled', () => {
    // the last four are 127.0.0.1 and 192.168.1.1 the way a URL parser reads them
    for (const raw of [
      'http://127.0.0.1/', 'http://127.0.0.1:8080/admin', 'http://10.0.0.5/', 'http://192.168.1.1/router',
      'http://169.254.169.254/latest/meta-data/', 'http://172.20.1.1/', 'http://100.64.0.1/', 'http://0.0.0.0/',
      'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://127.1/', 'http://192.168.001.001/',
    ]) {
      expect(normalizeWebsite(raw), raw).toBeNull();
    }
    // a public one is taken as it is
    expect(normalizeWebsite(`http://${A_PUBLIC}/`)?.href).toBe(`http://${A_PUBLIC}/`);
  });

  it('drops the fragment, and nothing else', () => {
    expect(normalizeWebsite('https://acme.example/page#top')?.href).toBe('https://acme.example/page');
  });

  it('trims what the owner typed, and reads it as URLs do', () => {
    expect(normalizeWebsite('  HTTPS://ACME.Example/Path  ')?.href).toBe('https://acme.example/Path');
    expect(normalizeWebsite('  https://acme.example  ')?.origin).toBe('https://acme.example');
  });

  it('is null for nothing usable', () => {
    for (const raw of ['', '   ', null, undefined, 0, false, 'https://', 'http://', 'https://acme example/', 'not a url at all']) {
      expect(normalizeWebsite(raw), String(raw)).toBeNull();
    }
  });
});

describe('setVerifyFetch', () => {
  it('is the fetch every lookup and every page goes through', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    try {
      const line = online({ A: SITE, pages: { [AT]: { body: tagged() } } });
      expect((await verifyWebsite(AT, TOKEN)).verified).toBe(true);
      expect((await verifyDns(AT, TOKEN)).verified).toBe(false);
      expect(globalFetch).not.toHaveBeenCalled();
      expect(line.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('verifyWebsite — the meta tag', () => {
  it('verifies the token in the site’s meta tag, and names the site it found it on', async () => {
    const line = online({ A: SITE, pages: { [AT]: { body: tagged() } } });
    expect(await verifyWebsite('acme.example', TOKEN)).toEqual({ verified: true, method: 'meta', detail: 'https://acme.example' });
    // asked for by hand, redirects included, and saying who is asking
    expect(line.pages()).toEqual(['/']);
    const ask = line.calls.find((c) => !c.url.startsWith(DOH))!;
    expect(ask.init).toEqual({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'StoreMap-Verify/1.0' } });
    expect(line.lookup()).toEqual(['acme.example', 'A']);
    expect(line.calls[0]!.init).toEqual({ headers: { accept: 'application/dns-json' }, signal: expect.any(AbortSignal) });
  });

  it('reads the tag with its attributes in either order, and in any case', async () => {
    for (const html of [
      `<meta content="${TOKEN}" name="storemap-verify">`,
      `<META NAME="StoreMap-Verify" CONTENT="${TOKEN}">`,
      `<meta name='storemap-verify' content='${TOKEN}'>`,
    ]) {
      online({ A: SITE, pages: { [AT]: { body: html } } });
      expect(await verifyWebsite(AT, TOKEN), html).toEqual({ verified: true, method: 'meta', detail: 'https://acme.example' });
    }
  });

  it('is not put off by other attributes, or other meta tags around it', async () => {
    online({
      A: SITE,
      pages: { [AT]: { body: `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width">\n<meta name="storemap-verify" content="${TOKEN}" id="verify">\n<title>Shop</title>` } },
    });
    expect((await verifyWebsite(AT, TOKEN)).verified).toBe(true);
  });

  it('refuses another token, and a token that is only somewhere else on the page', async () => {
    const elsewhere = [
      `<title>${TOKEN}</title>`,
      `<p>Our token is ${TOKEN}</p>`,
      `<meta property="storemap-verify" content="${TOKEN}">`, // a property, not a name
      `<link rel="storemap-verify" content="${TOKEN}">`,
      `<meta name="storemap-verify" id="x">`, // the name, and no content
    ];
    for (const body of elsewhere) {
      online({ A: SITE, pages: { [AT]: { body } } });
      expect(await verifyWebsite(AT, TOKEN), body).toEqual({ verified: false, detail: 'meta-not-found' });
    }
    // the tag, with another token in it — the comparison is exact, case and all
    for (const content of ['another-token', TOKEN.toLowerCase(), `${TOKEN} `]) {
      online({ A: SITE, pages: { [AT]: { body: tagged(content) } } });
      expect(await verifyWebsite(AT, TOKEN), content).toEqual({ verified: false, detail: 'token-mismatch' });
    }
  });
});

describe('verifyWebsite — before anything is fetched', () => {
  it('answers invalid-website and no-token without asking the network anything', async () => {
    const line = online({ A: SITE, pages: { [AT]: { body: tagged() } } });
    expect(await verifyWebsite('ftp://acme.example/', TOKEN)).toEqual({ verified: false, detail: 'invalid-website' });
    expect(await verifyWebsite('', TOKEN)).toEqual({ verified: false, detail: 'invalid-website' });
    expect(await verifyWebsite(AT, '')).toEqual({ verified: false, detail: 'no-token' });
    expect(line.calls).toEqual([]);
  });

  it('answers does-not-resolve when the lookup gives no IPv4 address', async () => {
    const lookups: Internet[] = [
      { pages: { [AT]: { body: tagged() } } }, // no record of the name
      { A: { 'acme.example': ['edge.acme.example.dns.cloudflare.net'] }, pages: { [AT]: { body: tagged() } } }, // a CNAME: no address yet
      { A: { 'www.acme.example': [A_PUBLIC] }, pages: { [AT]: { body: tagged() } } }, // another name's address
    ];
    for (const net of lookups) {
      const line = online(net);
      expect(await verifyWebsite(AT, TOKEN), JSON.stringify(net.A)).toEqual({ verified: false, detail: 'does-not-resolve' });
      expect(line.pages()).toEqual([]);
    }
  });

  it('refuses a name that resolves to a private address, and never asks for the page', async () => {
    for (const records of [['10.0.0.5'], [A_PUBLIC, '192.168.1.1'], ['169.254.169.254']]) {
      const line = online({ A: { 'acme.example': records }, pages: { [AT]: { body: tagged() }, 'http://10.0.0.5/': { body: tagged() } } });
      expect(await verifyWebsite(AT, TOKEN), records.join()).toEqual({ verified: false, detail: 'private-address' });
      expect(line.pages()).toEqual([]);
    }
  });

  it('needs no lookup for a literal address', async () => {
    const line = online({ pages: { [`http://${A_PUBLIC}/`]: { body: tagged() } } });
    expect(await verifyWebsite(`http://${A_PUBLIC}/`, TOKEN)).toEqual({ verified: true, method: 'meta', detail: `http://${A_PUBLIC}` });
    expect(line.calls.map((c) => c.url)).toEqual([`http://${A_PUBLIC}/`]);
  });

  it('never fetches an IPv6 literal: it is no name to resolve, so it resolves to nothing', async () => {
    const line = online({ pages: { 'http://[::1]/': { body: tagged() }, 'http://[::ffff:127.0.0.1]/': { body: tagged() } } });
    for (const site of ['http://[::1]/', 'http://[::ffff:127.0.0.1]/']) {
      expect(await verifyWebsite(site, TOKEN), site).toEqual({ verified: false, detail: 'does-not-resolve' });
    }
    expect(line.pages()).toEqual([]);
    expect(line.calls.every((c) => c.url.startsWith(DOH))).toBe(true);
  });
});

describe('verifyWebsite — redirects, followed by hand', () => {
  it('follows a relative or an absolute one, and names the site it landed on', async () => {
    online({
      A: { ...SITE, 'www.acme.example': [A_PUBLIC] },
      pages: {
        [AT]: hop('/moved'),
        'https://acme.example/moved': hop('https://www.acme.example/verify', 301),
        'https://www.acme.example/verify': { body: tagged() },
      },
    });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: true, method: 'meta', detail: 'https://www.acme.example' });
  });

  it('checks the address again on every hop', async () => {
    const targets: [string, string][] = [
      ['http://127.0.0.1/secret', 'private-address'],
      ['http://169.254.169.254/latest/meta-data/', 'private-address'],
      ['https://internal.acme.example/', 'private-address'], // a name of the inside, by its own name
      ['https://drift.acme.example/', 'does-not-resolve'],
    ];
    for (const [location, detail] of targets) {
      const line = online({ A: { ...SITE, 'internal.acme.example': ['10.1.2.3'] }, pages: { [AT]: hop(location) } });
      expect(await verifyWebsite(AT, TOKEN), location).toEqual({ verified: false, detail });
      expect(line.pages()).toEqual(['/']); // the first page alone: the target was never asked for
    }
  });

  it('refuses one to another scheme, and one that says nowhere', async () => {
    for (const [page, detail] of [
      [hop('ftp://acme.example/x'), 'bad-redirect'],
      [hop('javascript:alert(1)'), 'bad-redirect'],
      [{ status: 302 }, 'redirect-without-location'],
      [hop(''), 'redirect-without-location'],
    ] as [Page, string][]) {
      online({ A: SITE, pages: { [AT]: page } });
      expect(await verifyWebsite(AT, TOKEN), page.headers?.location).toEqual({ verified: false, detail });
    }
  });

  it('follows three, and no more', async () => {
    const final = 'https://acme.example/final';
    online({
      A: SITE,
      pages: {
        'https://acme.example/r1': hop('/r2'), 'https://acme.example/r2': hop('/r3'), 'https://acme.example/r3': hop('/final'),
        'https://acme.example/s1': hop('/s2'), 'https://acme.example/s2': hop('/s3'), 'https://acme.example/s3': hop('/s4'), 'https://acme.example/s4': hop('/final'),
        [final]: { body: tagged() },
      },
    });
    expect(await verifyWebsite('https://acme.example/r1', TOKEN)).toEqual({ verified: true, method: 'meta', detail: 'https://acme.example' });
    const line = online({
      A: SITE,
      pages: { 'https://acme.example/s1': hop('/s2'), 'https://acme.example/s2': hop('/s3'), 'https://acme.example/s3': hop('/s4'), 'https://acme.example/s4': hop('/final'), [final]: { body: tagged() } },
    });
    expect(await verifyWebsite('https://acme.example/s1', TOKEN)).toEqual({ verified: false, detail: 'too-many-redirects' });
    expect(line.pages()).toEqual(['/s1', '/s2', '/s3', '/s4']); // the fifth address was never asked
  });

  it('answers with the status of a page that is no 200', async () => {
    for (const status of [403, 404, 500, 204]) {
      online({ A: SITE, pages: { [AT]: { status, body: tagged() } } });
      expect(await verifyWebsite(AT, TOKEN), String(status)).toEqual({ verified: false, detail: `http-${status}` });
    }
  });
});

describe('verifyWebsite — what it reads, and what it survives', () => {
  const KIB = 1024;

  /** A body of `chunks` blocks of 256 KiB, the tag inside the one `inChunk` (1-based) and nowhere else. It counts what is pulled, and notices a cancel. */
  function bigBody(chunks: number, inChunk: number) {
    const block = 'x'.repeat(256 * KIB);
    const encoder = new TextEncoder();
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        const tag = `<meta name="storemap-verify" content="${TOKEN}">`;
        const text = pulled === inChunk ? block.slice(0, KIB) + tag + block.slice(KIB + tag.length) : block;
        controller.enqueue(encoder.encode(text));
        if (pulled === chunks) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    return { body, pulled: () => pulled, cancelled: () => cancelled };
  }

  it('reads no more than 512 KiB of a page: a tag past that is not seen, and the rest is never read', async () => {
    const beyond = bigBody(40, 3); // 10 MiB, the tag just after the cap
    online({ A: SITE, pages: { [AT]: { body: beyond.body } } });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: false, detail: 'meta-not-found' });
    expect(beyond.pulled()).toBeLessThan(6); // it stopped at the cap, rather than reading all ten megabytes
    expect(beyond.cancelled()).toBe(true);

    const within = bigBody(40, 2); // the tag inside the cap, of a body just as long
    online({ A: SITE, pages: { [AT]: { body: within.body } } });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: true, method: 'meta', detail: 'https://acme.example' });
    expect(within.pulled()).toBeLessThan(6);
  });

  it('never throws: a page that cannot be fetched, or read, is a refusal that says why', async () => {
    online({ A: SITE, pageError: new Error('connection reset') });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: false, detail: 'error: connection reset' });

    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<html>'));
        controller.error(new Error('cut off'));
      },
    });
    online({ A: SITE, pages: { [AT]: { body: cut } } });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: false, detail: 'error: cut off' });
  });
});

describe('verifyDns', () => {
  const RECORD = `"storemap-verify=${TOKEN}"`;

  it('verifies a TXT record "storemap-verify=TOKEN" on the site’s host', async () => {
    const line = online({ TXT: { 'acme.example': ['"v=spf1 include:_spf.example ~all"', RECORD] } });
    expect(await verifyWebsite(AT, TOKEN)).toEqual({ verified: false, detail: 'does-not-resolve' }); // no A record: the meta tag is out of reach
    expect(await verifyDns(AT, TOKEN)).toEqual({ verified: true, method: 'dns', detail: 'acme.example' });
    expect(line.lookup()).toEqual(['acme.example', 'TXT']);
  });

  it('joins a record the resolver splits into several quoted strings', async () => {
    online({ TXT: { 'acme.example': [`"storemap-" "verify=${TOKEN}"`] } });
    expect(await verifyDns(AT, TOKEN)).toEqual({ verified: true, method: 'dns', detail: 'acme.example' });
  });

  it('refuses another token under that name, and a host with no such record', async () => {
    const answers: [string[], string][] = [
      [['"storemap-verify=somebody-elses-token"'], 'token-mismatch'],
      [['"storemap-verify=TOK"', '"another=TOK"'], 'token-mismatch'], // a prefix of it is not it
      [['"v=spf1 -all"'], 'record-not-found'],
      [[], 'record-not-found'],
    ];
    for (const [records, detail] of answers) {
      online({ TXT: { 'acme.example': records } });
      expect(await verifyDns(AT, TOKEN), records.join()).toEqual({ verified: false, detail });
    }
  });

  it('answers dns: lookup failed when the resolver cannot give an answer', async () => {
    for (const answer of [new Response('gateway timeout', { status: 504 }), new Response('<html>not json</html>', { status: 200 })]) {
      setVerifyFetch((async () => answer) as unknown as typeof fetch);
      expect(await verifyDns(AT, TOKEN)).toEqual({ verified: false, detail: 'dns: lookup failed' });
    }
    setVerifyFetch((async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch);
    expect(await verifyDns(AT, TOKEN)).toEqual({ verified: false, detail: 'dns: lookup failed' });
  });

  it('asks for the host alone — a path, a port or a scheme is none of its business', async () => {
    const line = online({ TXT: { 'acme.example': [RECORD] } });
    expect(await verifyDns('http://acme.example:8080/shop?x=1', TOKEN)).toEqual({ verified: true, method: 'dns', detail: 'acme.example' });
    expect(line.calls.map((c) => c.url)).toEqual([`${DOH}?name=acme.example&type=TXT`]);
  });

  it('refuses the same unusable websites, and a missing token, before any lookup', async () => {
    const line = online({ TXT: { 'acme.example': [RECORD] } });
    expect(await verifyDns('http://127.0.0.1/', TOKEN)).toEqual({ verified: false, detail: 'invalid-website' });
    expect(await verifyDns('javascript:alert(1)', TOKEN)).toEqual({ verified: false, detail: 'invalid-website' });
    expect(await verifyDns(AT, '')).toEqual({ verified: false, detail: 'no-token' });
    expect(line.calls).toEqual([]);
  });
});

describe('newVerifyToken', () => {
  it('is a fresh url-safe token: 16 bytes of it, base64url', () => {
    expect(newVerifyToken()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newVerifyToken()).not.toBe(newVerifyToken());
  });
});
