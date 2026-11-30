import { randomBytes } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as L from '../src/domain/ledger';
import { CREW_ID } from '../src/domain/seed';
import { etInstant } from '../src/domain/time';
import type { Side } from '../src/domain/types';
import { AuthError, checkOtp, createSession, endSession, normalizePhone, sessionMember, startOtp } from './auth';
import type { Engine } from './engine';
import { sendTo } from './push';
import { buildProfile, buildVM } from './vm';

const COOKIE = 'tally_session';
type Viewer = { id: string; isAdmin: boolean } | null;
type Env = { Variables: { viewer: Viewer } };

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const str = (v: unknown, name: string, max = 500) => {
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${name} is required`);
  return v;
};
const side = (v: unknown): Side => {
  if (v !== 'yes' && v !== 'no') throw new HttpError(400, 'side must be yes or no');
  return v;
};

const newId = (p: string) => `${p}_${randomBytes(8).toString('hex')}`;
const inviteCode = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = randomBytes(8);
  return `${[...b.subarray(0, 4)].map((x) => abc[x % abc.length]).join('')}-${[...b.subarray(4)].map((x) => abc[x % abc.length]).join('')}`;
};

/** Fixed-window counter per key (in-process; fine for a single instance). */
export function rateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, { n: number; start: number }>();
  return (key: string, now = Date.now()) => {
    const h = hits.get(key);
    if (!h || now - h.start > windowMs) {
      hits.set(key, { n: 1, start: now });
      if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
      return true;
    }
    h.n++;
    return h.n <= limit;
  };
}

export function createApp(engine: Engine, opts: { trustProxy?: boolean } = {}) {
  const app = new Hono<Env>();
  const cfg = engine.cfg;
  const otpPerIp = rateLimiter(Number(process.env.OTP_PER_IP_PER_HOUR ?? 10), 3600_000);
  const clientIp = (c: Context<Env>) => {
    if (opts.trustProxy) {
      const xff = c.req.header('x-forwarded-for');
      if (xff) return xff.split(',')[0].trim();
    }
    try { return getConnInfo(c).remote.address ?? 'unknown'; } catch { return 'unknown'; }
  };

  app.onError((err, c) => {
    if (err instanceof HttpError || err instanceof AuthError) return c.json({ error: err.message }, err.status as 400);
    if (err instanceof L.LedgerError) return c.json({ error: err.message }, 409);
    console.error(err);
    return c.json({ error: 'Something went wrong' }, 500);
  });

  // JSON-only API + SameSite=Lax cookie: cross-site forms cannot forge requests.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && !(c.req.header('content-type') ?? '').includes('application/json')) {
      throw new HttpError(415, 'JSON only');
    }
    const viewer = await sessionMember(engine.db, getCookie(c, COOKIE), new Date());
    c.set('viewer', cfg.demo && viewer ? { ...viewer, isAdmin: true } : viewer);
    await next();
  });

  const me = (c: Context<Env>) => {
    const v = c.get('viewer');
    if (!v) throw new HttpError(401, 'Sign in to do that');
    return v;
  };
  const admin = (c: Context<Env>) => {
    const v = me(c);
    if (!v.isAdmin) throw new HttpError(403, 'Admins only');
    return v;
  };
  const body = async (c: Context<Env>) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const vm = async (c: Context<Env>) =>
    buildVM(await engine.read(), c.get('viewer'), {
      groupId: c.req.query('group'), inviteCode: c.req.query('invite'), now: engine.now(),
      demo: cfg.demo, feed: engine.feed.name, pushKey: engine.push.publicKey,
    });

  app.get('/api/health', (c) => c.json({ ok: true, db: engine.db.kind, feed: engine.feed.name, sms: engine.sms.name, demo: cfg.demo }));
  app.get('/api/state', async (c) => c.json(await vm(c)));
  app.get('/api/profile/:handle', async (c) => {
    const p = buildProfile(await engine.read(), c.req.param('handle'), c.get('viewer')?.id ?? null, engine.now());
    if (!p) throw new HttpError(404, 'No one by that handle');
    return c.json(p);
  });

  // ─── Auth ───────────────────────────────────────────────────────────────
  app.post('/api/auth/start', async (c) => {
    const phone = normalizePhone(str((await body(c)).phone, 'phone', 32));
    if (!otpPerIp(clientIp(c))) throw new HttpError(429, 'Too many codes from this network — try again later');
    const code = await startOtp(engine.db, cfg.otpSecret, phone, new Date());
    try {
      await engine.sms.send(phone, `Your Tally code is ${code}. It expires in 10 minutes.`);
    } catch (e) {
      console.error('[sms]', (e as Error).message);
      throw new HttpError(502, "Couldn't send the text — check the number and try again");
    }
    const existing = (await engine.db.query('select 1 from members where phone = $1', [phone])).rows.length > 0;
    // Without a real SMS provider (dev/demo), hand the code back so the flow is testable.
    return c.json({ phone, existing, ...(engine.sms.real ? {} : { devCode: code }) });
  });

  app.post('/api/auth/verify', async (c) => {
    const b = await body(c);
    const phone = normalizePhone(str(b.phone, 'phone', 32));
    await checkOtp(engine.db, cfg.otpSecret, phone, str(b.code, 'code', 12), new Date());
    const invite = typeof b.invite === 'string' && b.invite ? b.invite : undefined;
    let memberId = (await engine.db.query<{ id: string }>('select id from members where phone = $1', [phone])).rows[0]?.id;
    const isAdmin = cfg.adminPhones.has(phone);
    if (!memberId) {
      const name = str(b.name, 'name', 24).trim();
      const id = newId('m');
      const s = await engine.read();
      const base = name.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15) || 'caller';
      let handle = base.length >= 2 ? base : `${base}_x`;
      for (let i = 2; s.members.some((m) => m.handle === handle); i++) handle = `${base}${i}`;
      await engine.mutate(
        (st) => {
          let x = L.addMember(st, { id, name, handle });
          const code = invite ?? (cfg.demo && st.groups.some((g) => g.id === CREW_ID) ? st.groups.find((g) => g.id === CREW_ID)!.inviteCode : undefined);
          if (code) x = L.joinGroup(x, code, id);
          return x;
        },
        async (q) => { await q.query('update members set phone = $2, is_admin = $3 where id = $1', [id, phone, isAdmin]); },
      );
      memberId = id;
    } else {
      await engine.db.query('update members set is_admin = is_admin or $2 where id = $1', [memberId, isAdmin]);
      if (invite) await engine.mutate((st) => L.joinGroup(st, invite, memberId!));
    }
    const token = await createSession(engine.db, memberId, new Date());
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: cfg.cookieSecure, path: '/', maxAge: 90 * 24 * 3600 });
    c.set('viewer', { id: memberId, isAdmin: isAdmin || cfg.demo });
    return c.json(await vm(c));
  });

  app.post('/api/auth/logout', async (c) => {
    await endSession(engine.db, getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // ─── The loop ───────────────────────────────────────────────────────────
  app.post('/api/lock', async (c) => {
    const v = me(c);
    const b = await body(c);
    const reading = b.reading === undefined || b.reading === null ? undefined : str(b.reading, 'reading', 600);
    await engine.mutate((s, now) => L.lockEntry(s, str(b.dayId, 'dayId', 64), { memberId: v.id, side: side(b.side), conf: Number(b.conf), reading }, now));
    return c.json(await vm(c));
  });

  app.post('/api/nudge', async (c) => {
    const v = me(c);
    const b = await body(c);
    const dayId = str(b.dayId, 'dayId', 64), targetId = str(b.targetId, 'targetId', 64);
    const after = await engine.mutate((s, now) => {
      const day = L.findDay(s, dayId);
      if (L.phaseOf(day, now) !== 'open') throw new L.LedgerError('Nudges only work while the window is open');
      if (!s.groups.some((g) => g.memberIds.includes(v.id) && g.memberIds.includes(targetId))) throw new L.LedgerError('Not in your crew');
      if (day.entries.some((e) => e.memberId === targetId)) throw new L.LedgerError('Already locked');
      if (s.metrics.some((m) => m.kind === 'nudge' && m.dayCallId === dayId && m.memberId === v.id && m.targetId === targetId)) {
        throw new L.LedgerError('Already nudged');
      }
      return L.track(s, 'nudge', v.id, now, { dayCallId: dayId, targetId });
    });
    const from = after.members.find((m) => m.id === v.id)!;
    const day = L.findDay(after, dayId);
    const left = Math.max(0, Math.ceil((Date.parse(day.resolvesAt) - engine.now().getTime()) / 60_000));
    await sendTo(engine.db, engine.push, [targetId], {
      title: `${from.name} nudged you`, body: `${day.question} — ${left} min left to lock.`, url: '/', tag: `nudge-${dayId}`,
    });
    return c.json(await vm(c));
  });

  app.post('/api/track', async (c) => {
    const v = me(c);
    const b = await body(c);
    const kind = b.kind;
    if (kind !== 'open' && kind !== 'share' && kind !== 'invite') throw new HttpError(400, 'Unknown metric');
    const dayId = typeof b.dayId === 'string' ? b.dayId : undefined;
    await engine.mutate((s, now) => {
      if (kind === 'open' && s.metrics.some((m) => m.kind === 'open' && m.memberId === v.id && m.dayCallId === dayId)) return s;
      if (dayId) L.findDay(s, dayId);
      return L.track(s, kind, v.id, now, dayId ? { dayCallId: dayId } : {});
    });
    return c.json({ ok: true });
  });

  app.post('/api/appeal', async (c) => {
    const v = me(c);
    const b = await body(c);
    await engine.mutate((s, now) => L.fileAppeal(s, str(b.dayId, 'dayId', 64), v.id, str(b.note, 'note', 280), now));
    return c.json(await vm(c));
  });

  // ─── Crews ──────────────────────────────────────────────────────────────
  app.post('/api/groups', async (c) => {
    const v = me(c);
    const name = str((await body(c)).name, 'name', 32);
    const id = newId('g');
    await engine.mutate((s) => L.createGroup(s, { id, name, commissionerId: v.id, inviteCode: inviteCode() }));
    return c.json({ groupId: id });
  });

  app.post('/api/groups/join', async (c) => {
    const v = me(c);
    const code = str((await body(c)).code, 'code', 16);
    const after = await engine.mutate((s) => L.joinGroup(s, code, v.id));
    return c.json({ groupId: L.groupByCode(after, code)!.id });
  });

  // ─── Web push ───────────────────────────────────────────────────────────
  app.post('/api/push/subscribe', async (c) => {
    const v = me(c);
    const sub = (await body(c)).subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    const endpoint = str(sub?.endpoint, 'endpoint', 1000);
    if (!/^https:\/\//.test(endpoint)) throw new HttpError(400, 'Bad endpoint');
    const keys = { p256dh: str(sub?.keys?.p256dh, 'p256dh', 200), auth: str(sub?.keys?.auth, 'auth', 100) };
    await engine.db.query(
      'insert into push_subs (endpoint, member_id, keys) values ($1, $2, $3) on conflict (endpoint) do update set member_id = $2, keys = $3',
      [endpoint, v.id, JSON.stringify(keys)],
    );
    return c.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', async (c) => {
    const v = me(c);
    await engine.db.query('delete from push_subs where endpoint = $1 and member_id = $2', [str((await body(c)).endpoint, 'endpoint', 1000), v.id]);
    return c.json({ ok: true });
  });

  // ─── Admin console ──────────────────────────────────────────────────────
  app.get('/api/admin/ledger', async (c) => {
    admin(c);
    return c.json({ ledger: await engine.read(), now: engine.now().toISOString(), feed: engine.feed.name, feedError: engine.feedError, failing: [...engine.failing], demo: cfg.demo, graceMin: cfg.graceMs / 60_000 });
  });

  const adminOp = (path: string, fn: (b: Record<string, unknown>, actor: string) => (s: Parameters<Parameters<Engine['mutate']>[0]>[0], now: Date) => ReturnType<typeof L.setQuestion>) =>
    app.post(`/api/admin/${path}`, async (c) => {
      const v = admin(c);
      const b = await body(c);
      const actor = `admin:${v.id}`;
      await engine.mutate(fn(b, actor));
      return c.json({ ok: true });
    });

  adminOp('question', (b, actor) => (s, now) => {
    const spec = (b.sourceSpec ?? {}) as Record<string, unknown>;
    return L.setQuestion(s, {
      date: str(b.date, 'date', 10),
      question: str(b.question, 'question', 200),
      sourceSpec: {
        ticker: str(spec.ticker, 'ticker', 10),
        condition: str(spec.condition, 'condition', 20) as never,
        ...(spec.benchmark ? { benchmark: str(spec.benchmark, 'benchmark', 10) } : {}),
      },
    }, actor, now);
  });
  adminOp('resolve', (b, actor) => (s, now) => L.resolveManual(s, str(b.dayId, 'dayId', 64), side(b.outcome), str(b.evidence, 'evidence', 500), actor, now));
  adminOp('correct', (b, actor) => (s, now) => L.correctResolution(s, str(b.dayId, 'dayId', 64), side(b.outcome), str(b.evidence, 'evidence', 500), str(b.reason, 'reason', 500), actor, now));
  adminOp('appeals/close', (b, actor) => (s, now) => L.closeAppeals(s, str(b.dayId, 'dayId', 64), actor, now));
  adminOp('retry-feed', (b) => (s) => L.retryFeed(s, str(b.dayId, 'dayId', 64)));

  // ─── Demo only ──────────────────────────────────────────────────────────
  app.post('/api/demo/clock', async (c) => {
    if (!cfg.demo) throw new HttpError(404, 'Not found');
    const b = await body(c);
    if (b.real) await engine.setDemoClock(null);
    else await engine.setDemoClock(etInstant(str(b.date, 'date', 10), Number(b.h), Number(b.m)).getTime() + Number(b.s ?? 0) * 1000);
    await engine.tick();
    return c.json(await vm(c));
  });
  app.post('/api/demo/reset', async (c) => {
    if (!cfg.demo) throw new HttpError(404, 'Not found');
    admin(c);
    await engine.reset();
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
  app.post('/api/demo/failing', async (c) => {
    if (!cfg.demo) throw new HttpError(404, 'Not found');
    admin(c);
    const t = (await body(c)).tickers;
    engine.failing = new Set(Array.isArray(t) ? t.map(String).map((x) => x.trim().toUpperCase()).filter(Boolean) : []);
    return c.json({ ok: true });
  });

  return app;
}
