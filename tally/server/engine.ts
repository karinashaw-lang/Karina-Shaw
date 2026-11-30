import { autoResolve, phaseOf } from '../src/domain/ledger';
import type { Bar } from '../src/domain/market';
import { MockFeed } from '../src/domain/market';
import { emptyState, ensureSchedule, seedState } from '../src/domain/seed';
import { simulateCrew } from '../src/domain/sim';
import type { LedgerState } from '../src/domain/types';
import { currentDay } from '../src/domain/view';
import type { Db, Queryable } from './db';
import { snapshotFeed, type AsyncFeed } from './feed';
import { sendTo, type PushSender } from './push';
import { loadState, persistDiff } from './repo';
import type { SmsSender } from './sms';

export interface Config {
  demo: boolean;
  graceMs: number;
  adminPhones: Set<string>;
  otpSecret: string;
  cookieSecure: boolean;
}

export function configFromEnv(env = process.env): Config {
  const demo = env.TALLY_DEMO === '1';
  const otpSecret = env.OTP_SECRET || (demo || env.NODE_ENV !== 'production' ? 'dev-otp-secret' : '');
  if (!otpSecret) throw new Error('OTP_SECRET is required in production');
  return {
    demo,
    graceMs: Number(env.RESOLVE_GRACE_MIN ?? 45) * 60_000,
    adminPhones: new Set((env.ADMIN_PHONES ?? '').split(',').map((s) => s.trim()).filter(Boolean)),
    otpSecret,
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : env.NODE_ENV === 'production',
  };
}

const LEDGER_LOCK = 7_000_001;

export class Engine {
  private cache?: { state: LedgerState; at: number };
  private offsetMs = 0;
  failing = new Set<string>(); // demo: tickers the feed refuses
  /** Most recent feed error, shown in the admin console. */
  feedError: { at: string; message: string } | null = null;

  constructor(
    public db: Db,
    public cfg: Config,
    public feed: AsyncFeed,
    public push: PushSender,
    public sms: SmsSender,
  ) {}

  get demoOffset() {
    return this.offsetMs;
  }

  async init() {
    if (this.cfg.demo) {
      const row = (await this.db.query<{ value: { offsetMs: number } }>("select value from settings where key = 'demo_clock'")).rows[0];
      this.offsetMs = row?.value.offsetMs ?? 0;
      const any = (await this.db.query('select 1 from members limit 1')).rows.length;
      if (!any) await this.seedDemo();
    }
  }

  /** Ledger time. Real time, except in demo mode where the clock can be moved. */
  nowFn = () => new Date(Date.now() + this.offsetMs);
  now() {
    return this.nowFn();
  }

  async setDemoClock(target: number | null) {
    if (!this.cfg.demo) throw new Error('Demo mode only');
    this.offsetMs = target === null ? 0 : target - Date.now();
    await this.db.query(
      "insert into settings (key, value) values ('demo_clock', $1) on conflict (key) do update set value = $1",
      [JSON.stringify({ offsetMs: this.offsetMs })],
    );
    this.cache = undefined;
  }

  async read(): Promise<LedgerState> {
    if (this.cache && Date.now() - this.cache.at < 1000) return this.cache.state;
    const state = await loadState(this.db);
    this.cache = { state, at: Date.now() };
    return state;
  }

  /**
   * Serialised read-apply-persist. The advisory lock makes every ledger write
   * linear even across several server instances.
   */
  async mutate(
    fn: (s: LedgerState, now: Date) => LedgerState,
    extra?: (q: Queryable, after: LedgerState) => Promise<void>,
  ): Promise<LedgerState> {
    const now = this.now();
    const after = await this.db.tx(async (q) => {
      await q.query('select pg_advisory_xact_lock($1)', [LEDGER_LOCK]);
      const before = await loadState(q);
      const next = fn(before, now);
      await persistDiff(q, before, next);
      if (extra) await extra(q, next);
      return next;
    });
    this.cache = { state: after, at: Date.now() };
    return after;
  }

  invalidate() {
    this.cache = undefined;
  }

  private async seedDemo() {
    // Demo crew with 30 days of history. The seed's "you" becomes a regular bot.
    let s = seedState(new MockFeed(), this.now());
    s = { ...s, members: s.members.map((m) => (m.id === s.youId ? { ...m, name: 'Alex', handle: 'alex', bot: true } : m)) };
    await this.db.tx(async (q) => {
      await q.query('select pg_advisory_xact_lock($1)', [LEDGER_LOCK]);
      await persistDiff(q, { ...emptyState(), members: [], groups: [] }, s);
    });
  }

  async reset() {
    if (!this.cfg.demo) throw new Error('Demo mode only');
    await this.db.tx(async (q) => {
      await q.query('select pg_advisory_xact_lock($1)', [LEDGER_LOCK]);
      // TRUNCATE does not fire the row-level append-only triggers; demo mode only.
      await q.query('truncate notifications, push_subs, sessions, otp, metrics, appeals, audit, resolutions, entries, day_calls, group_members, groups, members restart identity cascade');
      await q.query("delete from settings where key = 'demo_clock'");
    });
    this.offsetMs = 0;
    this.cache = undefined;
    await this.seedDemo();
  }

  /** One scheduler pass: schedule → (demo crew) → fetch bars → resolve → notify. */
  async tick() {
    const now = this.now();
    const s = await this.read();
    const bars = new Map<string, Bar | null>();
    for (const d of s.days) {
      if (phaseOf(d, now) !== 'closed' || d.feedFailure) continue;
      for (const t of [d.sourceSpec.ticker, d.sourceSpec.benchmark]) {
        if (!t || bars.has(`${t}|${d.date}`)) continue;
        if (this.failing.has(t)) {
          bars.set(`${t}|${d.date}`, null);
          continue;
        }
        try {
          bars.set(`${t}|${d.date}`, await this.feed.fetchBar(t, d.date));
        } catch (e) {
          const message = `${t} ${d.date}: ${(e as Error).message}`;
          // Log once per distinct error, not every tick.
          if (this.feedError?.message !== message) console.warn(`[feed] ${message}`);
          this.feedError = { at: new Date().toISOString(), message };
        }
      }
    }
    const feed = snapshotFeed(this.feed.name, bars);
    const after = await this.mutate((st, t) => {
      let x = ensureSchedule(st, t);
      if (this.cfg.demo) x = simulateCrew(x, t);
      return autoResolve(x, feed, t, this.cfg.graceMs);
    });
    await this.notify(after, this.now());
  }

  /** Idempotent pushes: the 3:45 drop and each verdict (and each correction). */
  async notify(s: LedgerState, now: Date) {
    const claim = async (kind: string, dayId: string, memberIds: string[]) => {
      if (!memberIds.length) return [];
      const r = await this.db.query<{ member_id: string }>(
        `insert into notifications (kind, day_call_id, member_id)
         select $1, $2, m from unnest($3::text[]) as m
         where exists (select 1 from push_subs p where p.member_id = m)
         on conflict do nothing returning member_id`,
        [kind, dayId, memberIds],
      );
      return r.rows.map((x) => x.member_id);
    };
    const humans = s.members.filter((m) => !m.bot).map((m) => m.id);
    const day = currentDay(s, now);
    if (day && phaseOf(day, now) === 'open') {
      const ids = await claim('drop', day.id, humans.filter((id) => !day.entries.some((e) => e.memberId === id)));
      await sendTo(this.db, this.push, ids, { title: "Today's call is live", body: `${day.question} · 15 minutes. Streak on the line.`, url: '/', tag: `drop-${day.id}` });
    }
    for (const d of s.days) {
      const r = d.resolution;
      if (!r || now.getTime() - Date.parse(r.at) > 6 * 3600_000) continue;
      const seq = d.resolutionHistory.length - 1;
      for (const e of d.entries) {
        if (!humans.includes(e.memberId)) continue;
        const [id] = await claim(`verdict-${seq}`, d.id, [e.memberId]);
        if (!id) continue;
        const won = e.side === r.outcome;
        await sendTo(this.db, this.push, [id], {
          title: `${seq > 0 ? 'Corrected: ' : ''}${won ? 'CALLED IT' : 'YOU ATE IT'} ${won ? '+' : '−'}${e.conf}`,
          body: `${d.question} Reality said ${r.outcome.toUpperCase()}.`,
          url: '/',
          tag: `verdict-${d.id}`,
        });
      }
    }
  }
}
