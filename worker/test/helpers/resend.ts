/**
 * Resend, standing in for itself: its API takes an email and keeps it. Every
 * call is recorded — who the mail was to, from whom, the link in it — and
 * never the key it went with. What can go wrong with a call can be made to:
 * `setDown` (nothing reaches Resend), `refuseNext` (it turns a mail away).
 *
 * In process (`fetchImpl`) for the unit tests; on a local port (`listen`)
 * for the real Worker.
 */
import http from 'node:http';

export interface SentMail {
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
}

/** Where a call went and what it carried that matters: everything but the body's words. */
export interface ResendCall {
  url: string;
  authorization: string;
  mail: Omit<SentMail, 'id'>;
}

const LINK = /https?:\/\/[^\s]+\/(verify|reset)\?token=[A-Za-z0-9_-]+/;

export function resendFake() {
  const calls: ResendCall[] = [];
  const mails: SentMail[] = [];
  let down = false;
  let refusal: { status: number; message: string } | null = null;
  let listening: http.Server | null = null;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  async function handle(url: URL, init: { method: string; headers: Record<string, string>; body: string }): Promise<Response> {
    if (down) throw new TypeError('fetch failed: nothing reaches Resend');
    if (url.pathname !== '/emails' || init.method !== 'POST') {
      return json(404, { statusCode: 404, name: 'not_found_error', message: `The route ${url.pathname} was not found` });
    }
    const authorization = String(init.headers.authorization || '');
    if (!/^Bearer re_/.test(authorization)) return json(401, { statusCode: 401, name: 'invalid_api_key', message: '' });
    if (refusal) {
      const { status, message } = refusal;
      refusal = null;
      return json(status, { statusCode: status, name: status === 422 ? 'validation_error' : 'api_error', message });
    }
    const body = JSON.parse(init.body) as { from: string; to: string | string[]; subject: string; text: string; html: string };
    const mail: SentMail = {
      id: `re_mail_${mails.length + 1}`,
      from: body.from,
      to: Array.isArray(body.to) ? body.to : [body.to],
      subject: body.subject,
      text: body.text,
      html: body.html,
    };
    const { id, ...words } = mail;
    calls.push({ url: url.href, authorization, mail: words });
    mails.push(mail);
    return json(200, { id });
  }

  const fetchImpl = (async (input: unknown, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url: string }).url;
    return handle(new URL(href), { method: init?.method || 'GET', headers: init?.headers || {}, body: init?.body || '' });
  }) as unknown as typeof fetch;

  /** The stand-in behind Node's http, for a Worker that talks to a port. */
  async function serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) headers[name] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      // the address the Worker called — its own port in a test that has one
      const answer = await handle(new URL(req.url || '/', `http://${req.headers.host || 'resend.test'}`), { method: req.method || 'GET', headers, body });
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(await answer.text());
    } catch (err) {
      res.writeHead(500);
      res.end(String((err as Error).message));
    }
  }

  return {
    calls,
    mails,
    /** The mails sent to an address, oldest first. */
    to: (address: string): SentMail[] => mails.filter((m) => m.to.includes(address)),
    /** The link a mail carries — the only one in it. */
    link: (mail: SentMail): string => {
      const found = LINK.exec(mail.text);
      if (!found) throw new Error('the mail carries no link');
      return found[0];
    },
    /** The token of a link, as the page it opens reads it. */
    token: (link: string): string => new URL(link).searchParams.get('token') ?? '',
    /** Nothing reaches Resend — as an outage. */
    setDown: (value: boolean) => { down = value; },
    /** The next call is answered with this refusal. */
    refuseNext: (status: number, message: string) => { refusal = { status, message }; },
    /** Forget every mail, and work again. */
    reset: () => {
      mails.length = 0;
      calls.length = 0;
      down = false;
      refusal = null;
    },
    fetchImpl,
    /** On a local port, for a Worker that talks to one. Close it with `close`. */
    listen: () => {
      const server = http.createServer((req, res) => { void serve(req, res); });
      return new Promise<{ origin: string; port: number }>((resolve) => server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        listening = server;
        resolve({ origin: `http://127.0.0.1:${port}`, port });
      }));
    },
    close: () => new Promise<void>((done) => { if (listening) listening.close(() => done()); else done(); }),
  };
}

export type ResendFake = ReturnType<typeof resendFake>;
