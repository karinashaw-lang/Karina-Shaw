import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { etInstant } from '../src/domain/time';
import { createApp } from './app';
import { createDb, type Db } from './db';
import { Engine, type Config } from './engine';
import { MockAsyncFeed, PolygonFeed } from './feed';
import type { PushPayload, PushSender } from './push';
import { loadState } from './repo';
import { ConsoleSms } from './sms';

const DATE = '2026-12-01'; // Tuesday
const at = (h: number, m: number, s = 0) => new Date(etInstant(DATE, h, m).getTime() + s * 1000);

class FakePush implements PushSender {
  publicKey = 'test-key';
  sent: Array<{ endpoint: string; payload: PushPayload }> = [];
  async send(sub: { endpoint: string }, payload: PushPayload) {
    this.sent.push({ endpoint: sub.endpoint, payload });
    return true;
  }
}

let db: Db;
let engine: Engine;
let app: ReturnType<typeof createApp>;
let clock = at(9, 0);
const push = new FakePush();
const sms = new ConsoleSms();
const cfg: Config = { demo: false, graceMs: 30 * 60_000, adminPhones: new Set(['+15550000001']), otpSecret: 'test', cookieSecure: false };

async function call(path: string, opts: { body?: unknown; cookie?: string; method?: string } = {}) {
  const res = await app.request(path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(opts.cookie ? { cookie: opts.cookie } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

async function signUp(phone: string, name: string, invite?: string) {
  const start = await call('/api/auth/start', { body: { phone } });
  expect(start.status).toBe(200);
  const v = await call('/api/auth/verify', { body: { phone, code: start.json.devCode, name, invite } });
  expect(v.status).toBe(200);
  return v.cookie!;
}

beforeAll(async () => {
  // TEST_DATABASE_URL runs the suite against a real Postgres (wiped first).
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    const wipe = await createDb({ url });
    await wipe.query('drop schema public cascade; create schema public;');
    await wipe.close();
  }
  db = url ? await createDb({ url }) : await createDb({ pgliteDir: 'memory://' });
  engine = new Engine(db, cfg, new MockAsyncFeed(), push, sms);
  engine.nowFn = () => clock;
  await engine.init();
  app = createApp(engine);
}, 30_000);
afterAll(async () => { await db.close(); });

let admin: string, bea: string, cal: string, invite: string, dayId: string;

describe('server', () => {
  it('rejects bad phone numbers and wrong codes', async () => {
    expect((await call('/api/auth/start', { body: { phone: '12' } })).status).toBe(400);
    await call('/api/auth/start', { body: { phone: '+15550000009' } });
    const bad = await call('/api/auth/verify', { body: { phone: '+15550000009', code: '000000x', name: 'X' } });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/Wrong code/);
  });

  it('signs up, creates a crew, joins by invite', async () => {
    admin = await signUp('(555) 000-0001', 'Ada Admin');
    const st = await call('/api/state', { cookie: admin });
    expect(st.json.me).toMatchObject({ name: 'Ada Admin', isAdmin: true });
    const g = await call('/api/groups', { cookie: admin, body: { name: 'Desk Four' } });
    const s2 = await call(`/api/state?group=${g.json.groupId}`, { cookie: admin });
    invite = s2.json.group.inviteCode;
    bea = await signUp('+15550000002', 'Bea', invite);
    cal = await signUp('+15550000003', 'Cal', invite);
    const s3 = await call('/api/state', { cookie: bea });
    expect(s3.json.group.name).toBe('Desk Four');
    expect(s3.json.me.isAdmin).toBe(false);
    expect(s3.json.ladder).toHaveLength(3);
    // Anonymous invite viewers can see the crew, not lock.
    const anon = await call(`/api/state?invite=${invite}`);
    expect(anon.json.me).toBeNull();
    expect(anon.json.group.name).toBe('Desk Four');
    expect((await call('/api/lock', { body: { dayId: 'x', side: 'yes', conf: 60 } })).status).toBe(401);
  });

  it('admin sets the question; non-admins cannot', async () => {
    const q = { date: DATE, question: 'Will SPY close green today?', sourceSpec: { ticker: 'SPY', condition: 'close>open' } };
    expect((await call('/api/admin/question', { cookie: bea, body: q })).status).toBe(403);
    expect((await call('/api/admin/question', { cookie: admin, body: q })).status).toBe(200);
    dayId = `day_${DATE}`;
  });

  it('enforces the window, the reveal lock and immutability server-side', async () => {
    expect((await call('/api/lock', { cookie: bea, body: { dayId, side: 'no', conf: 80 } })).status).toBe(409);
    clock = at(15, 46);
    await call('/api/push/subscribe', { cookie: cal, body: { subscription: { endpoint: 'https://push.example/cal', keys: { p256dh: 'p', auth: 'a' } } } });
    await engine.tick();
    expect(push.sent.filter((p) => p.payload.title.includes('live'))).toHaveLength(1);
    await engine.tick();
    expect(push.sent.filter((p) => p.payload.title.includes('live'))).toHaveLength(1); // idempotent

    const r = await call('/api/lock', { cookie: bea, body: { dayId, side: 'no', conf: 80, reading: 'fade the bounce' } });
    expect(r.status).toBe(200);
    expect((await call('/api/lock', { cookie: bea, body: { dayId, side: 'yes', conf: 99 } })).json.error).toMatch(/never be edited/);

    // Cal hasn't locked: Bea's pick must not be in Cal's payload at all.
    const calView = await call('/api/state', { cookie: cal });
    const raw = JSON.stringify(calView.json);
    expect(raw).not.toContain('fade the bounce');
    const beaRow = calView.json.today.crew.find((c: { member: { name: string } }) => c.member.name === 'Bea');
    expect(beaRow.status).toBe('locked');
    expect(beaRow.side).toBeUndefined();
    expect(calView.json.today.split).toBeUndefined();

    // Public profile: no open-window pick, no phone number.
    const prof = await call('/api/profile/bea');
    expect(prof.status).toBe(200);
    expect(prof.json.member.handle).toBe('bea');
    expect(JSON.stringify(prof.json)).not.toContain('fade the bounce');
    expect(JSON.stringify(prof.json)).not.toContain('5550000002');
    expect(prof.json.receipts).toHaveLength(0);
    expect((await call('/api/profile/nobody')).status).toBe(404);

    // Nudge → push to Cal.
    expect((await call('/api/nudge', { cookie: bea, body: { dayId, targetId: beaRow.member.id } })).status).toBe(409);
    const calId = calView.json.me.id;
    expect((await call('/api/nudge', { cookie: bea, body: { dayId, targetId: calId } })).status).toBe(200);
    expect((await call('/api/nudge', { cookie: bea, body: { dayId, targetId: calId } })).json.error).toMatch(/Already nudged/);
    expect(push.sent.at(-1)!.payload.title).toBe('Bea nudged you');

    clock = at(15, 50);
    await call('/api/lock', { cookie: cal, body: { dayId, side: 'yes', conf: 65 } });
    const after = await call('/api/state', { cookie: cal });
    const b2 = after.json.today.crew.find((c: { member: { name: string } }) => c.member.name === 'Bea');
    expect(b2.side).toBe('no');
    expect(b2.reading).toBeUndefined(); // readings wait for the close
    expect(after.json.today.split).toEqual({ yes: 1, no: 1 });

    // Database-level immutability.
    await expect(db.query("update entries set side = 'yes'")).rejects.toThrow(/append-only/);
    await expect(db.query('delete from entries')).rejects.toThrow(/append-only/);
    await expect(db.query("update day_calls set question = 'x'")).rejects.toThrow(/frozen/);
  });

  it('resolves after the close, pushes verdicts, and corrections re-score', async () => {
    clock = at(16, 0, 5);
    await engine.tick();
    const s = await call('/api/state', { cookie: cal });
    expect(s.json.today.phase).toBe('resolved');
    expect(s.json.today.crew.find((c: { member: { name: string } }) => c.member.name === 'Bea').reading).toBe('fade the bounce');
    const outcome = s.json.today.day.resolution.outcome;
    expect(s.json.stats.pts).toBe(outcome === 'yes' ? 65 : -65);
    expect(push.sent.filter((p) => /CALLED IT|ATE IT/.test(p.payload.title))).toHaveLength(1); // only Cal subscribed
    const prof = await call('/api/profile/bea');
    expect(prof.json.receipts).toHaveLength(1);
    expect(prof.json.receipts[0].reading).toBe('fade the bounce');
    expect(prof.json.stats.w + prof.json.stats.l).toBe(1);

    const flipped = outcome === 'yes' ? 'no' : 'yes';
    expect((await call('/api/admin/correct', { cookie: admin, body: { dayId, outcome: flipped, evidence: 'NYSE official close', reason: 'bad print' } })).status).toBe(200);
    const s2 = await call('/api/state', { cookie: cal });
    expect(s2.json.stats.pts).toBe(-s.json.stats.pts);
    expect(s2.json.today.day.corrected).toBe(true);
    await engine.tick();
    expect(push.sent.at(-1)!.payload.title).toMatch(/^Corrected:/);
    await expect(db.query('delete from resolutions')).rejects.toThrow(/append-only/);
  });

  it('round-trips the ledger exactly', async () => {
    const fromDb = await loadState(db);
    engine.invalidate();
    expect(fromDb).toEqual(await engine.read());
    const day = fromDb.days.find((d) => d.id === dayId)!;
    expect(day.resolutionHistory).toHaveLength(2);
    expect(fromDb.audit.map((a) => a.action)).toEqual(expect.arrayContaining(['question.set', 'resolve.auto', 'resolve.correct']));
    expect(fromDb.metrics.map((m) => m.kind)).toEqual(expect.arrayContaining(['lock', 'nudge', 'nudge_response']));
  });

  it('hands feed failures to the admin after the grace period', async () => {
    const d2 = '2026-12-02';
    clock = new Date(etInstant(d2, 9, 0));
    await call('/api/admin/question', { cookie: admin, body: { date: d2, question: 'Will QQQ close green today?', sourceSpec: { ticker: 'QQQ', condition: 'close>open' } } });
    engine.failing.add('QQQ');
    clock = new Date(etInstant(d2, 16, 10));
    await engine.tick();
    let l = (await call('/api/admin/ledger', { cookie: admin })).json.ledger;
    expect(l.days.find((d: { date: string }) => d.date === d2).feedFailure).toBeUndefined();
    clock = new Date(etInstant(d2, 16, 31));
    await engine.tick();
    l = (await call('/api/admin/ledger', { cookie: admin })).json.ledger;
    expect(l.days.find((d: { date: string }) => d.date === d2).feedFailure).toMatch(/No QQQ/);
    const r = await call('/api/admin/resolve', { cookie: admin, body: { dayId: `day_${d2}`, outcome: 'no', evidence: 'Nasdaq official close below open' } });
    expect(r.status).toBe(200);
    expect((await call('/api/admin/ledger', { cookie: bea })).status).toBe(403);
  });
});

describe('rate limiter', () => {
  it('caps requests per key per window', async () => {
    const { rateLimiter } = await import('./app');
    const ok = rateLimiter(2, 1000);
    expect([ok('ip', 0), ok('ip', 1), ok('ip', 2), ok('other', 2), ok('ip', 1500)]).toEqual([true, true, false, true, true]);
  });
});

describe('polygon feed', () => {
  const fake = (routes: Record<string, unknown>) =>
    (async (url: string) => {
      const key = Object.keys(routes).find((k) => url.includes(k));
      return new Response(JSON.stringify(key ? routes[key] : { results: [] }), { status: 200 });
    }) as unknown as typeof fetch;

  it('reads daily bars for stocks', async () => {
    const t = (d: string) => etInstant(d, 0, 0).getTime();
    const f = new PolygonFeed('k', 'https://x', fake({
      '/SPY/range/1/day/': { results: [{ o: 1, c: 100, t: t('2026-11-27') }, { o: 101, c: 99, t: t('2026-11-30') }, { o: 99.5, c: 102, t: t('2026-12-01') }] },
    }));
    expect(await f.fetchBar('SPY', '2026-12-01')).toEqual({ ticker: 'SPY', date: '2026-12-01', open: 99.5, close: 102, prevClose: 99 });
    expect(await f.fetchBar('SPY', '2026-12-02')).toBeNull();
  });

  it('fails the startup check on a bad key', async () => {
    const f = new PolygonFeed('bad', 'https://x', (async () => new Response('{"error":"Unknown API Key"}', { status: 401 })) as unknown as typeof fetch);
    await expect(f.check()).rejects.toThrow(/401 \(check POLYGON_API_KEY\)/);
  });

  it('reads the 4:00 PM ET minute for crypto', async () => {
    const to = etInstant('2026-12-01', 16, 0).getTime();
    const toPrev = etInstant('2026-11-30', 16, 0).getTime();
    const f = new PolygonFeed('k', 'https://x', fake({
      [`/minute/${to - 600_000}/${to}`]: { results: [{ o: 1, c: 97000, t: to - 120_000 }, { o: 1, c: 97100, t: to - 60_000 }, { o: 1, c: 1, t: to }] },
      [`/minute/${toPrev - 600_000}/${toPrev}`]: { results: [{ o: 1, c: 96000, t: toPrev - 60_000 }] },
    }));
    expect(await f.fetchBar('BTC', '2026-12-01')).toMatchObject({ close: 97100, prevClose: 96000 });
  });
});
