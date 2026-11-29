// Accounts-lite: phone number + one-time SMS code → long-lived session cookie.
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Queryable } from './db';

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_HOUR = 5;
export const SESSION_TTL_MS = 90 * 24 * 3600_000;

export class AuthError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Normalise to E.164. Bare 10-digit numbers are treated as US/Canada. */
export function normalizePhone(input: string): string {
  const raw = input.trim();
  let digits = raw.replace(/[^\d]/g, '');
  if (!raw.startsWith('+')) {
    if (digits.length === 10) digits = `1${digits}`;
    else if (!(digits.length === 11 && digits.startsWith('1'))) throw new AuthError('Use an international number, e.g. +44…');
  }
  const e164 = `+${digits}`;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw new AuthError('That does not look like a phone number');
  return e164;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const codeHash = (secret: string, phone: string, code: string) => sha(`${secret}|${phone}|${code}`);

export async function startOtp(q: Queryable, secret: string, phone: string, now: Date): Promise<string> {
  const row = (await q.query<{ sent_count: number; window_start: Date }>('select sent_count, window_start from otp where phone = $1', [phone])).rows[0];
  const windowFresh = row && now.getTime() - new Date(row.window_start).getTime() < 3600_000;
  if (windowFresh && row.sent_count >= OTP_MAX_SENDS_PER_HOUR) throw new AuthError('Too many codes — try again in an hour', 429);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(now.getTime() + OTP_TTL_MS);
  await q.query(
    `insert into otp (phone, code_hash, expires_at, attempts, sent_count, window_start) values ($1, $2, $3, 0, 1, $4)
     on conflict (phone) do update set code_hash = $2, expires_at = $3, attempts = 0,
       sent_count = case when $5 then otp.sent_count + 1 else 1 end,
       window_start = case when $5 then otp.window_start else $4 end`,
    [phone, codeHash(secret, phone, code), expires.toISOString(), now.toISOString(), !!windowFresh],
  );
  return code;
}

export async function checkOtp(q: Queryable, secret: string, phone: string, code: string, now: Date) {
  const row = (await q.query<{ code_hash: string | null; expires_at: Date | null; attempts: number }>('select code_hash, expires_at, attempts from otp where phone = $1', [phone])).rows[0];
  if (!row?.code_hash || !row.expires_at) throw new AuthError('Request a code first');
  if (new Date(row.expires_at).getTime() < now.getTime()) throw new AuthError('That code expired — request a new one');
  if (row.attempts >= OTP_MAX_ATTEMPTS) throw new AuthError('Too many attempts — request a new code', 429);
  const a = Buffer.from(row.code_hash, 'hex');
  const b = Buffer.from(codeHash(secret, phone, String(code).trim()), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await q.query('update otp set attempts = attempts + 1 where phone = $1', [phone]);
    throw new AuthError('Wrong code');
  }
  await q.query('update otp set code_hash = null where phone = $1', [phone]);
}

export async function createSession(q: Queryable, memberId: string, now: Date): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await q.query('insert into sessions (token_hash, member_id, expires_at) values ($1, $2, $3)', [
    sha(token), memberId, new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
  ]);
  return token;
}

export async function sessionMember(q: Queryable, token: string | undefined, now: Date) {
  if (!token) return null;
  const row = (await q.query<{ id: string; is_admin: boolean; expires_at: Date }>(
    'select m.id, m.is_admin, s.expires_at from sessions s join members m on m.id = s.member_id where s.token_hash = $1',
    [sha(token)],
  )).rows[0];
  if (!row || new Date(row.expires_at).getTime() < now.getTime()) return null;
  return { id: row.id, isAdmin: row.is_admin };
}

export async function endSession(q: Queryable, token: string | undefined) {
  if (token) await q.query('delete from sessions where token_hash = $1', [sha(token)]);
}
