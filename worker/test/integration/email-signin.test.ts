/**
 * The email-and-password sign-in on the runtime it deploys to: an instance
 * that named it (SIGNIN_PROVIDER), with Resend standing in for itself on a
 * local port — the real Worker hashing the password, the real D1 holding the
 * account and its links, the real HTTP carrying the session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from '../harness';
import { resendFake, type ResendFake } from '../helpers/resend';

const JSONH = { 'content-type': 'application/json' };
const PASSWORD = 'a password of mine';
const ANA = 'ana@example.test';

const post = (server: TestServer, path: string, body: unknown) =>
  server.fetch(path, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
/** Who the Worker says a request carrying `cookie` is signed in as. */
const signedInAs = async (srv: TestServer, cookie: string): Promise<{ email: string } | null> => {
  const res = await srv.fetch('/api/auth/me', { headers: { cookie } });
  return (JSON.parse(await res.text()) as { user: { email: string } | null }).user;
};
const cookieOf = (res: Response): string => {
  const cookie = /st_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0];
  if (!cookie) throw new Error('the answer set no session');
  return cookie;
};

let server: TestServer;
let resend: ResendFake;
let resendsOrigin: string;

beforeAll(async () => {
  resend = resendFake();
  resendsOrigin = (await resend.listen()).origin;
  server = await startServer({
    SIGNIN_PROVIDER: 'email', RESEND_API_KEY: 're_test_harness', EMAIL_FROM: 'StoreMap <no-reply@example.test>',
    RESEND_API_BASE: resendsOrigin, PASSWORD_ITERATIONS: '1000',
  });
}, 120_000);
afterAll(async () => {
  await server?.close();
  await resend?.close();
});

describe('the email sign-in, on the runtime', () => {
  it('is offered once named — and Hanko, left out by name, is neither offered nor answered', async () => {
    expect((await server.json('/api/auth/me')).providers).toMatchObject({ email: true, hanko: false });
    expect((await post(server, '/api/auth/hanko', { token: 'a.hanko.token' })).status).toBe(403);
  });

  it('signs up by a mailed link, and in with the password it chose', async () => {
    const made = await post(server, '/api/auth/email/signup', { email: 'Ana@Example.test', password: PASSWORD });
    expect(made.status).toBe(200);
    expect(await made.json()).toEqual({ ok: true, sent: true });
    expect(made.headers.get('set-cookie')).toBeNull();

    // the mail as Resend took it: the key in its header, the link to this instance's own page
    const mail = resend.to(ANA)[0]!;
    expect(mail.subject).toContain('Confirm your email');
    const link = resend.link(mail);
    expect(link).toMatch(new RegExp(`^${server.origin}/verify\\?token=[A-Za-z0-9_-]{43}$`));
    expect(resend.calls[0]).toMatchObject({
      url: `${resendsOrigin}/emails`,
      authorization: 'Bearer re_test_harness',
      mail: { from: 'StoreMap <no-reply@example.test>', to: [ANA] },
    });

    // before the link is opened the password opens nothing
    expect((await post(server, '/api/auth/email/signin', { email: ANA, password: PASSWORD })).status).toBe(403);
    const opened = await post(server, '/api/auth/email/verify', { token: resend.token(link) });
    expect(opened.status).toBe(200);
    expect(await signedInAs(server, cookieOf(opened))).toMatchObject({ email: ANA, name: 'ana' });
    const row = (await server.env.DB.prepare('SELECT provider, email_verified_at, password_hash FROM users WHERE email = ?').bind(ANA).first()) as Record<string, unknown>;
    expect(row.provider).toBe('email');
    expect(row.email_verified_at).toBeTruthy();
    expect(String(row.password_hash)).toMatch(/^pbkdf2-sha256\$1000\$/);

    // the password opens the account; a wrong one is refused in the words an address with no account is
    expect((await post(server, '/api/auth/email/signin', { email: ANA, password: PASSWORD })).status).toBe(200);
    const wrong = await post(server, '/api/auth/email/signin', { email: ANA, password: 'not-it-not-it' });
    const stranger = await post(server, '/api/auth/email/signin', { email: 'nobody@example.test', password: PASSWORD });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual(await stranger.json());
  });

  it('sets a forgotten password by a link — ending the sessions the account had, and working once', async () => {
    const old = cookieOf(await post(server, '/api/auth/email/signin', { email: ANA, password: PASSWORD }));
    expect(await signedInAs(server, old)).toMatchObject({ email: ANA });

    expect(await (await post(server, '/api/auth/email/link', { email: ANA })).json()).toEqual({ ok: true });
    const mail = resend.to(ANA).at(-1)!;
    expect(mail.subject).toContain('Set your password');
    const token = resend.token(resend.link(mail));

    const reset = await post(server, '/api/auth/email/reset', { token, password: 'a new password' });
    expect(reset.status).toBe(200);
    expect(await signedInAs(server, old)).toBeNull();
    expect(await signedInAs(server, cookieOf(reset))).toMatchObject({ email: ANA });
    expect((await post(server, '/api/auth/email/reset', { token, password: 'yet another' })).status).toBe(400);
    expect((await post(server, '/api/auth/email/signin', { email: ANA, password: PASSWORD })).status).toBe(401);
    expect((await post(server, '/api/auth/email/signin', { email: ANA, password: 'a new password' })).status).toBe(200);
  });
});
