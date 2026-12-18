/**
 * The email-and-password sign-in that SIGNIN_PROVIDER can name instead of
 * Hanko: that it is not there unless named; what it keeps its word on — an
 * address is an account's only once a link sent to it is opened, a link
 * works once, nothing says who has an account; and its mail, through Resend.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { startApi, rows, JSONH, type Api, type Caller } from './helpers/api';
import { resendFake, type ResendFake } from './helpers/resend';
import { upsertUser } from '../src/session';
import { hashPassword, verifyPassword, takeLink, issueLink, LINK_TTL, iterationsOf } from '../src/emailauth';
import { sha256Hex } from '../src/util';

/** An instance that offers the email sign-in alone, at a low work factor (the mail goes to the stand-in). */
const EMAIL = {
  SIGNIN_PROVIDER: 'email', RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'StoreMap <no-reply@map.example>', PASSWORD_ITERATIONS: '1000',
};
const WRONG = 'Email or password is not right.';
const NOT_CONFIRMED = 'This email hasn’t been confirmed yet. Open the link we sent you.';
const ASK_AGAIN = 'That link has expired or has been used. Ask for another one.';
const ROUTES = ['signup', 'signin', 'link', 'verify', 'reset'];
const PASSWORD = 'a password of mine';

let resend: ResendFake;
let api: Api | undefined;
/** The network address the tests give their callers: a new one for each instance, since the in-memory limiters count per address — and keep counting across tests. */
let address = 0;

/** The instance, with Resend standing in for itself. */
async function started(vars: Record<string, string | undefined> = {}) {
  resend = resendFake();
  vi.stubGlobal('fetch', resend.fetchImpl);
  api = await startApi({ ...EMAIL, ...vars });
  address += 1;
  return api;
}

/** A caller of `api` from an address of its own: its rate-limit counters are nobody else's. */
const own = (): string => `198.18.${address >> 8}.${address & 255}`;
const caller = (headers: Record<string, string> = {}, ip = own()): Caller => api!.from({ 'cf-connecting-ip': ip, ...headers });

/** A route's answer: its status, its JSON, and the response itself (for the cookie it may have set). */
interface Answer {
  status: number;
  body: any;
  res: Response;
}

const call = async (who: Caller, route: string, body: unknown): Promise<Answer> => {
  const res = await who.fetch(`/api/auth/email/${route}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json(), res };
};
const signUp = (who: Caller, email: string, password = PASSWORD) => call(who, 'signup', { email, password });
const signIn = (who: Caller, email: string, password: string) => call(who, 'signin', { email, password });

/** The session an answer set, as the cookie the browser would send back. */
const sessionOf = (res: Response, ip = own()): Caller => {
  const cookie = /st_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0];
  if (!cookie) throw new Error('the answer set no session');
  return caller({ cookie }, ip);
};

/** The token of the last link sent to an address. `all`: every mail so far had better be that one. */
const tokenFor = (email: string, all = true): string => {
  const mails = resend.to(email);
  if (!mails.length || (all && mails.length !== 1)) throw new Error(`${mails.length} mails went to ${email}, not one`);
  return resend.token(resend.link(mails[mails.length - 1]!));
};

/** Signs up, opens the confirming link: an account whose password opens it. */
async function confirmedAccount(who: Caller, email: string, password = PASSWORD): Promise<void> {
  await signUp(who, email, password);
  await call(who, 'verify', { token: tokenFor(email) });
}

const account = async (email: string) => (await rows(api!.env, 'SELECT * FROM users WHERE email = ?', email))[0]!;
const links = async (email: string) => rows(api!.env, 'SELECT t.* FROM email_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = ? ORDER BY t.created_at, t.hash', email);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  api?.close();
  api = undefined;
});

describe('the switch', () => {
  it('is not there unless SIGNIN_PROVIDER names it — whatever else is set', async () => {
    await started({ SIGNIN_PROVIDER: undefined });
    for (const route of ROUTES) {
      const res = (await call(api!.anon, route, { email: 'ana@example.com', password: PASSWORD, token: 'anything' })).res;
      expect(res.status, route).toBe(404);
      expect(res.headers.get('set-cookie'), route).toBeNull();
    }
    // the browser is not told of it, and no mail went anywhere
    expect((await api!.anon.json('/api/auth/me')).providers).toMatchObject({ email: false });
    expect(resend.calls).toEqual([]);
  });

  it('named without Resend’s key: every route answers 503, and it is still not offered', async () => {
    await started({ RESEND_API_KEY: undefined });
    for (const route of ROUTES) expect((await call(api!.anon, route, { email: 'ana@example.com', password: PASSWORD })).status, route).toBe(503);
    expect((await api!.anon.json('/api/auth/me')).providers).toMatchObject({ email: false });
    expect(await rows(api!.env, 'SELECT * FROM users')).toEqual([]);
  });

  it('is offered once it is named and keyed — beside Hanko, or in its place', async () => {
    await started({ SIGNIN_PROVIDER: 'hanko,email', HANKO_API_URL: 'https://login.example' });
    expect((await api!.anon.json('/api/auth/me')).providers).toMatchObject({ email: true, hanko: true, hankoApiUrl: 'https://login.example' });
    api!.close();
    // named alone, it is the sign-in: Hanko is neither offered nor answered
    await started({ HANKO_API_URL: 'https://login.example' });
    expect((await api!.anon.json('/api/auth/me')).providers).toMatchObject({ email: true, hanko: false });
    const hanko = await api!.anon.fetch('/api/auth/hanko', { method: 'POST', headers: JSONH, body: JSON.stringify({ token: 'a.hanko.token' }) });
    expect(hanko.status).toBe(403);
  });
});

describe('signing up', () => {
  it('makes an account that opens nothing until the link sent to it is opened — and then it does', async () => {
    await started();
    const who = caller();
    // an address nobody signed up with is refused in the same words as a wrong password
    expect((await signIn(who, 'stranger@example.com', PASSWORD)).body).toEqual({ error: WRONG });

    const made = await signUp(who, 'Ana@Example.com');
    expect(made.status).toBe(200);
    expect(made.res.headers.get('set-cookie')).toBeNull();
    expect(made.body).toEqual({ ok: true, sent: true });

    // one mail: to the address, from the operator's address, with the confirming link
    expect(resend.mails).toHaveLength(1);
    const mail = resend.mails[0]!;
    expect(resend.calls[0]).toMatchObject({ url: 'https://api.resend.com/emails', authorization: 'Bearer re_test_key' });
    expect(mail.to).toEqual(['ana@example.com']);
    expect(mail.from).toBe('StoreMap <no-reply@map.example>');
    expect(mail.subject).toBe('Confirm your email — map.example');
    const link = resend.link(mail);
    expect(link).toMatch(/^http:\/\/map\.example\/verify\?token=[A-Za-z0-9_-]{43}$/);
    expect(mail.html).toContain(`href="${link}"`);
    expect(mail.text).not.toContain(PASSWORD);

    // the account: its password hashed and salted, its address not yet proved
    const row = await account('ana@example.com');
    expect(row).toMatchObject({ provider: 'email', email: 'ana@example.com', name: 'ana', email_verified_at: null });
    expect(row.password_hash).toMatch(/^pbkdf2-sha256\$1000\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(await verifyPassword(PASSWORD, row.password_hash)).toBe(true);
    expect(await verifyPassword('a password of yours', row.password_hash)).toBe(false);
    // and the link: kept as its hash, for a day
    const [kept] = await links('ana@example.com');
    expect(kept!.purpose).toBe('verify');
    expect(kept!.expires_at - kept!.created_at).toBe(LINK_TTL.verify);
    expect(kept!.hash).toBe(await sha256Hex(resend.token(link)));

    // before the link is opened the password opens nothing — and since it is the right one, the account's own is told why
    expect((await signIn(who, 'ana@example.com', PASSWORD)).body).toEqual({ error: NOT_CONFIRMED });
    expect((await signIn(who, 'ana@example.com', 'a password of yours')).body).toEqual({ error: WRONG });

    const opened = await call(who, 'verify', { token: resend.token(link) });
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ user: { id: row.id, email: 'ana@example.com', name: 'ana' } });
    expect((await sessionOf(opened.res).json('/api/auth/me')).user.email).toBe('ana@example.com');
    expect((await account('ana@example.com')).email_verified_at).not.toBeNull();

    // the link worked once
    expect((await call(who, 'verify', { token: resend.token(link) })).body).toEqual({ error: ASK_AGAIN });
    expect(await links('ana@example.com')).toEqual([]);
    // and the password opens the account from here on
    const in_ = await signIn(who, 'ana@example.com', PASSWORD);
    expect(in_.status).toBe(200);
    expect((await sessionOf(in_.res).json('/api/auth/me')).user.id).toBe(row.id);
  });

  it('gives an address that already has an account the same answer — and stores no password: what goes to it is the way to set one', async () => {
    await started();
    const who = caller();
    await api!.signIn('hana', 'hana@example.com'); // an account made another way
    const before = await account('hana@example.com');

    const again = await signUp(who, 'hana@example.com', 'a password that is not hers');
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ok: true, sent: true });

    expect(await account('hana@example.com')).toEqual(before);
    // one mail: to the account's own address, and it sets a password rather than confirming one
    const mail = resend.mails[0]!;
    expect(resend.mails).toHaveLength(1);
    expect(mail.to).toEqual(['hana@example.com']);
    expect(mail.subject).toBe('Set your password — map.example');
    expect(mail.text).toContain('A password was asked for this address on map.example.');
    expect(mail.text).toContain('for the next 30 minutes');
    expect(mail.html).toContain(`href="${resend.link(mail)}"`);
    // whoever follows it sets the password — and opens the account with it
    expect((await call(who, 'reset', { token: resend.token(resend.link(mail)), password: 'the password I choose' })).status).toBe(200);
    expect((await signIn(who, 'hana@example.com', 'the password I choose')).status).toBe(200);
    expect((await signIn(who, 'hana@example.com', 'a password that is not hers')).status).toBe(401);
  });

  it('sends no mail when Resend cannot be reached — says so, and the link asked for afterwards still finishes the sign-up', async () => {
    await started();
    const who = caller();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    resend.setDown(true);
    expect((await signUp(who, 'ana@example.com')).body).toEqual({ ok: true, sent: false });
    expect(said).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0])).toContain('Resend could not be reached');
    expect(String(said.mock.calls)).not.toContain('re_test_key');
    // the link whose mail did not go does not stand: nothing is left to follow, and the next asking is not held back
    expect(await links('ana@example.com')).toEqual([]);
    resend.setDown(false);
    // a sign-up nothing was sent for is the same as any other: its link is asked for, and works
    await call(who, 'link', { email: 'ana@example.com' });
    expect(resend.to('ana@example.com')[0]!.subject).toBe('Confirm your email — map.example');
    expect((await call(who, 'verify', { token: tokenFor('ana@example.com') })).status).toBe(200);
  });

  it('says what Resend answered when it turns a mail away — and never the key it was asked with', async () => {
    await started();
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    resend.refuseNext(401, '');
    expect((await signUp(caller(), 'ana@example.com')).body).toEqual({ ok: true, sent: false });
    expect(said).toHaveBeenCalledTimes(1);
    expect(String(said.mock.calls[0])).toContain('Resend answered 401');
    expect(String(said.mock.calls)).not.toContain('re_test_key');
  });
});

describe('signing in', () => {
  it('locks a password after ten wrong ones for the rest of a quarter of an hour — and says of a lock what it says of a wrong password', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    for (let i = 0; i < 10; i++) expect((await signIn(who, 'ana@example.com', 'not-it-not-it')).body).toEqual({ error: WRONG });
    // the eleventh is the right password, and it changes nothing
    const locked = await signIn(who, 'ana@example.com', PASSWORD);
    expect(locked.status).toBe(401);
    expect(locked.body).toEqual({ error: WRONG });
    expect(locked.res.headers.get('set-cookie')).toBeNull();
    expect(await account('ana@example.com')).toMatchObject({ signin_failed_count: 11 });

    // a quarter of an hour after the first wrong one, the password is tried again
    await api!.env.DB.prepare('UPDATE users SET signin_failed_at = signin_failed_at - 1000').run();
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(200);
    expect(await account('ana@example.com')).toMatchObject({ signin_failed_count: 0, signin_failed_at: null });
  });

  it('counts the failures from the first one after a quiet quarter of an hour', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    for (let i = 0; i < 9; i++) await signIn(who, 'ana@example.com', 'not-it-not-it');
    // nine wrong, then a while: the tenth wrong one starts the count again rather than locking
    await api!.env.DB.prepare('UPDATE users SET signin_failed_at = signin_failed_at - 1000').run();
    await signIn(who, 'ana@example.com', 'not-it-not-it');
    expect(await account('ana@example.com')).toMatchObject({ signin_failed_count: 1 });
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(200);
  });

  it('hashes a password again at the work now asked for, the next time it is given', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    // a hash left by a time that asked for less work
    await api!.env.DB.prepare('UPDATE users SET password_hash = ? WHERE email = ?').bind(await hashPassword(PASSWORD, 700), 'ana@example.com').run();
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(200);
    const after = (await account('ana@example.com')).password_hash as string;
    expect(iterationsOf(after)).toBe(1000);
    expect(after).not.toContain('$700$');
    // and the password is still the account's
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(200);
  });
});

describe('the links', () => {
  it('are asked for by address: the same answer whether or not there is an account, and a mail only where there is one', async () => {
    await started();
    const who = caller();
    expect((await call(who, 'link', { email: 'nobody@example.com' })).body).toEqual({ ok: true });
    expect((await call(who, 'link', { email: 'nobody@example.com' })).status).toBe(200);
    expect(resend.mails).toEqual([]);

    // an account that signed up and has not confirmed: the confirming link again
    await signUp(who, 'ana@example.com');
    await api!.env.DB.prepare('UPDATE email_tokens SET created_at = created_at - 61').run(); // its first link is a minute old
    resend.reset();
    await call(who, 'link', { email: 'ana@example.com' });
    expect(resend.mails.map((m) => m.subject)).toEqual(['Confirm your email — map.example']);
    expect(resend.link(resend.mails[0]!)).toMatch(/^http:\/\/map\.example\/verify\?token=/);

    // a confirmed one, and one made another way (no password yet): the link that sets a password
    await call(who, 'verify', { token: tokenFor('ana@example.com') });
    await api!.signIn('hana', 'hana@example.com');
    resend.reset();
    for (const email of ['ana@example.com', 'hana@example.com']) {
      await call(who, 'link', { email });
      expect(resend.to(email).map((m) => m.subject)).toEqual(['Set your password — map.example']);
    }
    // good for half an hour
    const [kept] = await links('hana@example.com');
    expect(kept!.purpose).toBe('reset');
    expect(kept!.expires_at - kept!.created_at).toBe(LINK_TTL.reset);
  });

  it('go one to an account a minute: asked for again straight away, nothing more is sent', async () => {
    await started();
    const who = caller();
    await signUp(who, 'ana@example.com');
    expect((await signUp(who, 'ana@example.com')).body).toEqual({ ok: true, sent: false });
    await call(who, 'link', { email: 'ana@example.com' });
    expect(resend.mails).toHaveLength(1);
    expect(await links('ana@example.com')).toHaveLength(1);
    // a minute on, another goes out — and the first is still good
    await api!.env.DB.prepare('UPDATE email_tokens SET created_at = created_at - 61').run();
    await call(who, 'link', { email: 'ana@example.com' });
    expect(resend.mails).toHaveLength(2);
    expect(await links('ana@example.com')).toHaveLength(2);
    const [first, second] = resend.to('ana@example.com');
    expect(resend.token(resend.link(first!))).not.toBe(resend.token(resend.link(second!)));
    expect((await call(who, 'verify', { token: resend.token(resend.link(first!)) })).status).toBe(200);
  });

  it('set a password — ending every session the account had — and work once', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    const here = sessionOf((await signIn(who, 'ana@example.com', PASSWORD)).res);
    expect((await here.json('/api/auth/me')).user.email).toBe('ana@example.com');

    await call(who, 'link', { email: 'ana@example.com' });
    const token = tokenFor('ana@example.com', false); // the second mail to the account: the first confirmed it
    // a password too short is refused, and the link is not used up by it
    expect((await call(who, 'reset', { token, password: 'short' })).status).toBe(400);
    // and a link for setting a password is not one for confirming an address
    expect((await call(who, 'verify', { token })).status).toBe(400);
    expect(await links('ana@example.com')).toHaveLength(1);

    const reset = await call(who, 'reset', { token, password: 'a new password' });
    expect(reset.status).toBe(200);
    expect(reset.body).toEqual({ user: { id: expect.any(String), email: 'ana@example.com', name: 'ana' } });
    // the session from before is ended: the password is new because the old one was not to be trusted
    expect((await here.json('/api/auth/me')).user).toBeNull();
    expect((await sessionOf(reset.res).json('/api/auth/me')).user.email).toBe('ana@example.com');
    expect(await rows(api!.env, 'SELECT * FROM sessions')).toHaveLength(1);
    // the link worked once, and the old password is gone
    expect((await call(who, 'reset', { token, password: 'another new one' })).body).toEqual({ error: ASK_AGAIN });
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(401);
    expect((await signIn(who, 'ana@example.com', 'a new password')).status).toBe(200);
  });

  it('end a lock too: for a password set by link the wrong guesses are forgotten', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    for (let i = 0; i < 10; i++) await signIn(who, 'ana@example.com', 'not-it-not-it');
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(401);
    await call(who, 'link', { email: 'ana@example.com' });
    const token = resend.token(resend.link(resend.to('ana@example.com')[1]!));
    expect((await call(who, 'reset', { token, password: 'a new password' })).status).toBe(200);
    expect(await account('ana@example.com')).toMatchObject({ signin_failed_count: 0, signin_failed_at: null });
    expect((await signIn(who, 'ana@example.com', 'a new password')).status).toBe(200);
  });

  it('are unknown, run out or used: the same answer, and nothing done', async () => {
    await started();
    const who = caller();
    await confirmedAccount(who, 'ana@example.com');
    const id = (await account('ana@example.com')).id as string;
    const gone = await issueLink(api!.env, id, 'reset');
    expect(gone).not.toBeNull();
    await api!.env.DB.prepare('UPDATE email_tokens SET expires_at = 0').run();
    for (const token of ['', 'not-a-token', 'x'.repeat(300), gone]) {
      expect((await call(who, 'verify', { token })).body, `verify ${token}`).toEqual({ error: ASK_AGAIN });
      expect((await call(who, 'reset', { token, password: 'a new password' })).body, `reset ${token}`).toEqual({ error: ASK_AGAIN });
    }
    expect(await takeLink(api!.env, gone!, 'reset')).toBeNull();
    expect((await signIn(who, 'ana@example.com', 'a new password')).status).toBe(401);
    // the run-out link went with its refusal
    expect(await links('ana@example.com')).toEqual([]);
  });
});

describe('what it refuses', () => {
  it('an address it cannot send to, or a password too short — and says which', async () => {
    await started();
    const who = caller();
    expect((await call(who, 'signup', {})).body).toEqual({ error: 'Enter an email address.' });
    for (const email of ['ana', 'ana@', 'a@b', 'a b@c.co', `${'a'.repeat(250)}@b.co`]) {
      expect((await signUp(who, email)).body, String(email)).toEqual({ error: 'Enter an email address.' });
    }
    for (const password of ['', 'short', 'a'.repeat(201), 'with a\nline break', 12345678]) {
      expect((await signUp(who, 'ana@example.com', password as string)).body, String(password)).toEqual({ error: 'A password needs at least 8 characters.' });
    }
    expect((await call(who, 'signup', { email: 'ana@example.com' })).body).toEqual({ error: 'A password needs at least 8 characters.' });
    expect((await call(who, 'link', { email: 'ana' })).body).toEqual({ error: 'Enter an email address.' });
    // a sign-in with something missing is refused in the words of a wrong password
    expect((await call(who, 'signin', { email: 'ana@example.com' })).body).toEqual({ error: WRONG });
    expect((await call(who, 'signin', { email: 'ana@example.com', password: { $ne: 1 } })).body).toEqual({ error: WRONG });
    expect(await rows(api!.env, 'SELECT * FROM users')).toEqual([]);
    expect(resend.mails).toEqual([]);
  });

  it('twenty requests a minute from one address, and sixty sign-ins', async () => {
    await started();
    const who = caller();
    for (let i = 0; i < 20; i++) expect((await signUp(who, `ana${i}@example.com`)).status).toBe(200);
    const blocked = await signUp(who, 'ana20@example.com');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.res.headers.get('retry-after'))).toBeGreaterThan(50);
    expect(resend.mails).toHaveLength(20);
    // the sign-in has the limiter of its own that Hanko's has
    for (let i = 0; i < 60; i++) expect((await signIn(who, 'nobody@example.com', 'not-it-not-it')).status, String(i)).toBe(401);
    expect((await signIn(who, 'nobody@example.com', 'not-it-not-it')).status).toBe(429);
  });
});

describe('accounts with more than one way in', () => {
  it('another provider taking over an account whose address was never confirmed takes the password with it', async () => {
    await started();
    const who = caller();
    // a sign-up nobody confirmed: the address may be anyone's
    await signUp(who, 'hana@example.com', 'a password that is not hers');
    await upsertUser(api!.env, { provider: 'hanko', sub: 'hanko-1', email: 'hana@example.com', name: 'Hana', avatarUrl: '' });
    expect(await account('hana@example.com')).toMatchObject({ provider: 'hanko', password_hash: null, password_set_at: null, email_verified_at: null });

    // a confirmed account keeps its password beside the new way in
    await confirmedAccount(who, 'ana@example.com');
    await upsertUser(api!.env, { provider: 'hanko', sub: 'hanko-2', email: 'ana@example.com', name: 'Ana', avatarUrl: '' });
    const row = await account('ana@example.com');
    expect(row).toMatchObject({ provider: 'hanko', email_verified_at: expect.any(String) });
    expect(await verifyPassword(PASSWORD, row.password_hash as string)).toBe(true);
    expect((await signIn(who, 'ana@example.com', PASSWORD)).status).toBe(200);
  });

  it('go with the account: an account that is gone has no links', async () => {
    await started();
    const who = caller();
    await signUp(who, 'ana@example.com');
    const token = tokenFor('ana@example.com');
    await api!.env.DB.prepare('DELETE FROM users WHERE email = ?').bind('ana@example.com').run();
    expect((await call(who, 'verify', { token })).body).toEqual({ error: ASK_AGAIN });
    expect(await rows(api!.env, 'SELECT * FROM email_tokens')).toEqual([]);
  });
});

describe('the hashing and the links, on their own', () => {
  it('a password’s hash is salted: the same password twice is stored twice, differently', async () => {
    const one = await hashPassword(PASSWORD, 1000);
    const two = await hashPassword(PASSWORD, 1000);
    expect(one).not.toBe(two);
    expect(iterationsOf(one)).toBe(1000);
    expect(await verifyPassword(PASSWORD, one)).toBe(true);
    for (const not of ['', 'a password of yours', `${PASSWORD} `]) expect(await verifyPassword(not, one)).toBe(false);
    // something that is not a hash of this kind matches nothing
    for (const junk of ['', 'pbkdf2-sha256$1000$', '$1$abc$def', 'plain words']) expect(await verifyPassword(PASSWORD, junk)).toBe(false);
    expect(iterationsOf('plain words')).toBe(0);
  });

  it('a link is for one thing: the one sent to confirm an address does not set a password', async () => {
    await started();
    const who = caller();
    await signUp(who, 'ana@example.com');
    const token = tokenFor('ana@example.com');
    expect((await call(who, 'reset', { token, password: 'a new password' })).body).toEqual({ error: ASK_AGAIN });
    // and it is still the confirming link
    expect((await call(who, 'verify', { token })).status).toBe(200);
  });
});
