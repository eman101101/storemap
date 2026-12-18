/**
 * Email-and-password sign-in: the alternative to Hanko, for the day the
 * operator wants the accounts kept here rather than with a service. It is
 * behind a switch (SIGNIN_PROVIDER, config.ts) and is not there at all unless
 * the switch names it: its routes answer 404 (routes/email-auth.ts) and the
 * browser is not told of it. Its mail — confirm an address, set a password —
 * goes through Resend.
 *
 * What it keeps its word on:
 *  - a password is stored as PBKDF2-HMAC-SHA256, with a salt of its own, at
 *    the work factor OWASP asks for — and never in the clear anywhere;
 *  - a link in an email is 32 random bytes, of which the database keeps only
 *    its hash: good for one use, and for a while;
 *  - an address is an account's only once a link sent to it has been opened.
 *    Until then a password opens nothing, and a sign-up with an address that
 *    already has an account stores no password at all: what it sends is the
 *    way to set one.
 */
import type { Config, Env } from './config';
import { first, run, runMeta } from './db';
import { fromB64Url, randomToken, sha256Hex, timingSafeEqual, toB64Url, utf8 } from './util';

const SALT_BYTES = 16;
const KEY_BYTES = 32;

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const material = await crypto.subtle.importKey('raw', utf8(password) as BufferSource, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' }, material, KEY_BYTES * 8);
  return new Uint8Array(bits);
}

/** A password as it is stored: `pbkdf2-sha256$<iterations>$<salt>$<key>`, the last two base64url. */
export async function hashPassword(password: string, iterations: number): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return `pbkdf2-sha256$${iterations}$${toB64Url(salt)}$${toB64Url(await pbkdf2(password, salt, iterations))}`;
}

const HASH = /^pbkdf2-sha256\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

/** The work a hash was given — 0 for something that is not one of these. */
export function iterationsOf(hash: string): number {
  return Number(HASH.exec(hash)?.[1]) || 0;
}

/**
 * Whether a password is the one a hash was made from. The comparison does
 * not say where two keys first differ. A string that is not a hash of this
 * kind is never matched — but the work is done all the same, so that a
 * password checked against it takes no less time than a real one.
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const parts = HASH.exec(hash);
  if (!parts) {
    await pbkdf2(password, new Uint8Array(SALT_BYTES), 1_000);
    return false;
  }
  const salt = fromB64Url(parts[2]!);
  const key = fromB64Url(parts[3]!);
  return timingSafeEqual(await pbkdf2(password, salt, Number(parts[1])), key);
}

const standIns = new Map<number, Promise<string>>();

/**
 * The hash a password is checked against when there is none to check it
 * against — an address without an account, or an account without a password —
 * so that such a sign-in costs what a real one does and answers no faster.
 * Made once per work factor, per isolate.
 */
export function standInHash(iterations: number): Promise<string> {
  let made = standIns.get(iterations);
  if (!made) {
    made = hashPassword(randomToken(32), iterations);
    standIns.set(iterations, made);
  }
  return made;
}

/* ---------------- The links ---------------- */

/** How long a link is good for, by what it is for: a day to confirm an address, half an hour to set a password. */
export const LINK_TTL = { verify: 24 * 3600, reset: 30 * 60 } as const;
export type LinkPurpose = keyof typeof LINK_TTL;

/**
 * A fresh link for an account — or null when one was made for it, for the
 * same thing, less than a minute ago: that one is still on its way. Only the
 * link's hash is kept (migrate.ts 033); the link itself goes into the mail.
 */
export async function issueLink(env: Env, userId: string, purpose: LinkPurpose): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  await run(env, 'DELETE FROM email_tokens WHERE expires_at < ?', now);
  const recent = await first(env, 'SELECT 1 FROM email_tokens WHERE user_id = ? AND purpose = ? AND created_at > ? LIMIT 1', userId, purpose, now - 60);
  if (recent) return null;
  const token = randomToken(32);
  await run(
    env,
    'INSERT INTO email_tokens (hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    await sha256Hex(token), userId, purpose, now, now + LINK_TTL[purpose]
  );
  return token;
}

/**
 * The account a link is for — taking the link with it, so that it works
 * once. null for a link unknown here, run out, of another purpose, or used
 * already. The delete is the claim: of two requests carrying the same link,
 * one of them changes nothing.
 */
export async function takeLink(env: Env, token: string, purpose: LinkPurpose): Promise<string | null> {
  const row = await linkRow(env, token, purpose);
  if (!row) return null;
  // taken whether or not it is still good: a link that ran out goes with its refusal
  const claimed = await runMeta(env, 'DELETE FROM email_tokens WHERE hash = ?', await sha256Hex(token));
  if (claimed.changes !== 1 || Number(row.expires_at) < Math.floor(Date.now() / 1000)) return null;
  return row.user_id;
}

async function linkRow(env: Env, token: string, purpose: LinkPurpose): Promise<{ user_id: string; expires_at: number } | null> {
  const row = await first(env, 'SELECT user_id, expires_at FROM email_tokens WHERE hash = ? AND purpose = ?', await sha256Hex(token), purpose);
  return row && typeof row.user_id === 'string' ? { user_id: row.user_id, expires_at: Number(row.expires_at) } : null;
}

/** A link taken back: its mail did not go, so it is to be neither followed nor counted as sent. */
export async function takeBack(env: Env, token: string): Promise<void> {
  await run(env, 'DELETE FROM email_tokens WHERE hash = ?', await sha256Hex(token));
}

/* ---------------- The mail ---------------- */

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Resend did not take an email. What it said — never the key it was sent with. */
export class MailError extends Error {
  constructor(message: string) {
    super(message);
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  }
}

/** Who the mail is from: EMAIL_FROM, or no-reply@ at the site's own host. */
function mailFrom(env: Env, cfg: Config): string {
  return env.EMAIL_FROM || `StoreMap <no-reply@${hostOf(cfg.publicBaseUrl)}>`;
}

/** One email, sent by Resend's API. Nothing of it is kept here. */
export async function sendMail(env: Env, cfg: Config, mail: Mail, fetchImpl: Fetch = fetch): Promise<void> {
  const base = (env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '');
  let res: Response;
  try {
    res = await fetchImpl(`${base}/emails`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.RESEND_API_KEY || ''}` },
      body: JSON.stringify({ from: mailFrom(env, cfg), to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text }),
    });
  } catch (err) {
    throw new MailError(`Resend could not be reached: ${(err as Error).message}`);
  }
  if (!res.ok) throw new MailError(`Resend answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A mail of this sign-in: a line or two, the link, and what to make of it. The link stands alone on its line. */
function mailAbout(site: string, to: string, subject: string, line: string, link: string, linkWords: string, after: string): Mail {
  return {
    to,
    subject,
    text: `Hello,\n\n${line}\n\n${link}\n\n${after}\n\n— ${site}`,
    html: `<p>Hello,</p><p>${esc(line)}</p><p><a href="${link}">${esc(linkWords)}</a></p><p>${esc(after)}</p><p>— ${esc(site)}</p>`,
  };
}

/** The link that confirms an address — sent at sign-up. */
export function verifyMail(cfg: Config, to: string, link: string): Mail {
  const site = hostOf(cfg.publicBaseUrl);
  return mailAbout(
    site,
    to,
    `Confirm your email — ${site}`,
    `Someone is signing up for ${site} with this address. Open this link to confirm it is yours.`,
    link,
    'Confirm your email',
    'It works once, for the next 24 hours. Until it is opened, nothing is signed in — so if this wasn’t you, there is nothing to do.'
  );
}

/** The link that sets a password — asked for because it is forgotten, or sent because the address already has an account. */
export function resetMail(cfg: Config, to: string, link: string): Mail {
  const site = hostOf(cfg.publicBaseUrl);
  return mailAbout(
    site,
    to,
    `Set your password — ${site}`,
    `A password was asked for this address on ${site}. Open this link to set a new one.`,
    link,
    'Set your password',
    'It works once, for the next 30 minutes. If you didn’t ask for this, ignore this email: the password stays as it is until the link is opened.'
  );
}
