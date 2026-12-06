/**
 * A stand-in for the tracker's ingest endpoint (Sentry's, GlitchTip's) on a
 * local port: the Worker is pointed at it by a DSN, and every envelope that
 * arrives is taken apart for a test to look at.
 */
import http from 'node:http';

/** What the stand-in reads off Node's request and response, typed by hand. */
interface Incoming {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: 'data', listener: (chunk: Uint8Array) => void): void;
  on(event: 'end', listener: () => void): void;
}
interface Outgoing {
  writeHead(status: number): void;
  end(): void;
}

export interface Frame {
  filename: string;
  lineno: number;
  colno: number;
  function?: string;
}

/** The event an envelope carries — the fields the tests read. */
export interface Report {
  event_id: string;
  timestamp: number;
  platform: string;
  level: string;
  logger: string;
  release: string;
  environment: string;
  transaction?: string;
  request?: { url: string; method: string; headers: Record<string, string> };
  exception: { values: { type: string; value: string; stacktrace: { frames: Frame[] } }[] };
  tags?: Record<string, string>;
  user?: { id: string };
}

export interface Envelope {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** The two header lines, as sent. */
  lines: string[];
  /** The third part, as the bytes that arrived. */
  payload: Uint8Array;
  event: Report;
}

const text = new TextDecoder();

/** The endpoint: it records and answers 200. `dsn` is what a Worker's SENTRY_DSN should be. */
export function capture() {
  const envelopes: Envelope[] = [];
  const server: {
    listen(port: number, host: string, onListening: () => void): void;
    close(onClosed: () => void): void;
    address(): { port: number } | string | null; // a TCP listener answers with the port; the others are pipes and sockets
  } = http.createServer((req: Incoming, res: Outgoing) => {
    const chunks: Uint8Array[] = [];
    req.on('data', (chunk: Uint8Array) => { chunks.push(chunk); });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const first = body.indexOf(10);
      const second = body.indexOf(10, first + 1);
      const payload = body.subarray(second + 1);
      envelopes.push({
        method: String(req.method),
        url: String(req.url),
        headers: req.headers,
        lines: [body.subarray(0, first).toString('utf8'), body.subarray(first + 1, second).toString('utf8')],
        payload,
        event: JSON.parse(text.decode(payload)) as Report,
      });
      res.writeHead(200);
      res.end();
    });
  });
  return {
    envelopes,
    /** Everything that arrived — URL, headers, the whole envelope — as one string, to search for a leak. */
    raw: () =>
      envelopes.map((e) => `${e.method} ${e.url} ${JSON.stringify(e.headers)}\n${e.lines.join('\n')}\n${text.decode(e.payload)}`).join('\n'),
    /** The port it listens on; the DSN to give a Worker is `http://public@127.0.0.1:<port>/42`. */
    listen: () =>
      new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
