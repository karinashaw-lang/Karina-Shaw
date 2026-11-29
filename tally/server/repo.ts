// Ledger ⇄ Postgres. Every domain operation is a pure function
// LedgerState → LedgerState; persistDiff writes exactly what it appended.
// The ledger only grows, so the diff is small and unambiguous.
import type {
  Appeal, AuditEvent, DayCall, Entry, Group, LedgerState, Member, MetricEvent, Resolution, SourceSpec,
} from '../src/domain/types';
import type { Queryable } from './db';

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

export async function loadState(q: Queryable): Promise<LedgerState> {
  // Sequential: inside a transaction these share one connection.
  const run = async <T extends unknown[]>(qs: { [K in keyof T]: () => Promise<T[K]> }) => {
    const out: unknown[] = [];
    for (const f of qs) out.push(await f());
    return out as T;
  };
  const [members, groups, gm, days, entries, res, appeals, audit, metrics] = await run([
    () => q.query<{ id: string; name: string; handle: string; bot: boolean }>('select id, name, handle, bot from members order by created_at, id'),
    () => q.query<{ id: string; name: string; invite_code: string; commissioner_id: string }>('select * from groups order by created_at, id'),
    () => q.query<{ group_id: string; member_id: string }>('select group_id, member_id from group_members order by pos'),
    () => q.query<{ id: string; date: string; question: string; opens_at: Date; resolves_at: Date; source_spec: SourceSpec; feed_failure: string | null }>('select * from day_calls order by date'),
    () => q.query<{ day_call_id: string; member_id: string; side: 'yes' | 'no'; conf: number; reading: string | null; locked_at: Date }>('select * from entries order by locked_at, member_id'),
    () => q.query<{ day_call_id: string; outcome: 'yes' | 'no'; source: 'auto' | 'admin'; feed: string | null; evidence: string; at: Date; actor: string; reason: string | null }>('select * from resolutions order by day_call_id, seq'),
    () => q.query<{ day_call_id: string; member_id: string; note: string; at: Date; status: Appeal['status'] }>('select * from appeals order by day_call_id, seq'),
    () => q.query<{ id: string; at: Date; actor: string; action: AuditEvent['action']; day_call_id: string; detail: string }>('select * from audit order by pos'),
    () => q.query<{ kind: MetricEvent['kind']; member_id: string; day_call_id: string | null; target_id: string | null; at: Date }>('select * from metrics order by id'),
  ]);

  const byDay = <T extends { day_call_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.day_call_id, [...(m.get(r.day_call_id) ?? []), r]);
    return m;
  };
  const e = byDay(entries.rows), r = byDay(res.rows), a = byDay(appeals.rows);

  const dayCalls: DayCall[] = days.rows.map((d) => {
    const history: Resolution[] = (r.get(d.id) ?? []).map((x) => ({
      outcome: x.outcome, source: x.source, evidence: x.evidence, at: iso(x.at), actor: x.actor,
      ...(x.feed ? { feed: x.feed } : {}), ...(x.reason ? { reason: x.reason } : {}),
    }));
    return {
      id: d.id,
      date: d.date,
      question: d.question,
      opensAt: iso(d.opens_at),
      resolvesAt: iso(d.resolves_at),
      sourceSpec: d.source_spec,
      entries: (e.get(d.id) ?? []).map((x): Entry => Object.freeze({
        memberId: x.member_id, side: x.side, conf: x.conf, lockedAt: iso(x.locked_at),
        ...(x.reading ? { reading: x.reading } : {}),
      })),
      resolution: history.at(-1),
      resolutionHistory: history,
      appeals: (a.get(d.id) ?? []).map((x) => ({ memberId: x.member_id, note: x.note, at: iso(x.at), status: x.status })),
      ...(d.feed_failure ? { feedFailure: d.feed_failure } : {}),
    };
  });

  return {
    version: 1,
    youId: '',
    members: members.rows.map((m): Member => ({ id: m.id, name: m.name, handle: m.handle, ...(m.bot ? { bot: true } : {}) })),
    groups: groups.rows.map((g): Group => ({
      id: g.id, name: g.name, inviteCode: g.invite_code, commissionerId: g.commissioner_id,
      memberIds: gm.rows.filter((x) => x.group_id === g.id).map((x) => x.member_id),
    })),
    days: dayCalls,
    audit: audit.rows.map((x) => ({ id: x.id, at: iso(x.at), actor: x.actor, action: x.action, dayCallId: x.day_call_id, detail: x.detail })),
    metrics: metrics.rows.map((x) => ({
      kind: x.kind, memberId: x.member_id, at: iso(x.at),
      ...(x.day_call_id ? { dayCallId: x.day_call_id } : {}), ...(x.target_id ? { targetId: x.target_id } : {}),
    })),
  };
}

export async function persistDiff(q: Queryable, before: LedgerState, after: LedgerState) {
  if (before === after) return;

  const oldMembers = new Map(before.members.map((m) => [m.id, m]));
  for (const m of after.members) {
    const o = oldMembers.get(m.id);
    if (!o) await q.query('insert into members (id, name, handle, bot) values ($1, $2, $3, $4)', [m.id, m.name, m.handle, !!m.bot]);
    else if (o.name !== m.name || o.handle !== m.handle) await q.query('update members set name = $2, handle = $3 where id = $1', [m.id, m.name, m.handle]);
  }

  const oldGroups = new Map(before.groups.map((g) => [g.id, g]));
  for (const g of after.groups) {
    const o = oldGroups.get(g.id);
    if (!o) await q.query('insert into groups (id, name, invite_code, commissioner_id) values ($1, $2, $3, $4)', [g.id, g.name, g.inviteCode, g.commissionerId]);
    const had = new Set(o?.memberIds ?? []);
    for (const id of g.memberIds) if (!had.has(id)) await q.query('insert into group_members (group_id, member_id) values ($1, $2)', [g.id, id]);
  }

  const oldDays = new Map(before.days.map((d) => [d.id, d]));
  for (const d of after.days) {
    const o = oldDays.get(d.id);
    if (!o) {
      await q.query(
        'insert into day_calls (id, date, question, opens_at, resolves_at, source_spec, feed_failure) values ($1, $2, $3, $4, $5, $6, $7)',
        [d.id, d.date, d.question, d.opensAt, d.resolvesAt, JSON.stringify(d.sourceSpec), d.feedFailure ?? null],
      );
    } else if (
      o.question !== d.question || JSON.stringify(o.sourceSpec) !== JSON.stringify(d.sourceSpec) ||
      o.opensAt !== d.opensAt || o.resolvesAt !== d.resolvesAt || (o.feedFailure ?? null) !== (d.feedFailure ?? null)
    ) {
      await q.query(
        'update day_calls set question = $2, opens_at = $3, resolves_at = $4, source_spec = $5, feed_failure = $6 where id = $1',
        [d.id, d.question, d.opensAt, d.resolvesAt, JSON.stringify(d.sourceSpec), d.feedFailure ?? null],
      );
    }
    const had = new Set((o?.entries ?? []).map((x) => x.memberId));
    for (const x of d.entries) {
      if (had.has(x.memberId)) continue;
      await q.query(
        'insert into entries (day_call_id, member_id, side, conf, reading, locked_at) values ($1, $2, $3, $4, $5, $6)',
        [d.id, x.memberId, x.side, x.conf, x.reading ?? null, x.lockedAt],
      );
    }
    const oldRes = o?.resolutionHistory.length ?? 0;
    for (let i = oldRes; i < d.resolutionHistory.length; i++) {
      const x = d.resolutionHistory[i];
      await q.query(
        'insert into resolutions (day_call_id, seq, outcome, source, feed, evidence, at, actor, reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
        [d.id, i, x.outcome, x.source, x.feed ?? null, x.evidence, x.at, x.actor, x.reason ?? null],
      );
    }
    for (let i = 0; i < d.appeals.length; i++) {
      const x = d.appeals[i];
      const ox = o?.appeals[i];
      if (!ox) {
        await q.query(
          'insert into appeals (day_call_id, seq, member_id, note, at, status) values ($1, $2, $3, $4, $5, $6)',
          [d.id, i, x.memberId, x.note, x.at, x.status],
        );
      } else if (ox.status !== x.status) {
        await q.query('update appeals set status = $3 where day_call_id = $1 and seq = $2', [d.id, i, x.status]);
      }
    }
  }

  for (const x of after.audit.slice(before.audit.length)) {
    await q.query('insert into audit (id, at, actor, action, day_call_id, detail) values ($1, $2, $3, $4, $5, $6)', [x.id, x.at, x.actor, x.action, x.dayCallId, x.detail]);
  }
  for (const x of after.metrics.slice(before.metrics.length)) {
    await q.query('insert into metrics (kind, member_id, day_call_id, target_id, at) values ($1, $2, $3, $4, $5)', [x.kind, x.memberId, x.dayCallId ?? null, x.targetId ?? null, x.at]);
  }
}
