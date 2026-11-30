// What a viewer is allowed to see. The reveal lock is enforced HERE, on the
// server: raw entries never leave this module for a viewer who hasn't locked.
import { ladder, receiptsFor, statsFor, type LadderRow, type Stats } from '../src/domain/stats';
import { etDate, nextMarketDay, windowFor } from '../src/domain/time';
import type { DayCall, Group, LedgerState, Receipt, Resolution, SourceSpec, Entry } from '../src/domain/types';
import { currentDay, dayView } from '../src/domain/view';
import type { Phase } from '../src/domain/ledger';

export interface PublicMember { id: string; name: string; handle: string }

export interface PublicDay {
  id: string;
  date: string;
  question: string;
  opensAt: string;
  resolvesAt: string;
  sourceSpec: SourceSpec;
  resolution?: Resolution;
  corrected: boolean;
}

export interface PublicCrewRow {
  member: PublicMember;
  status: 'locked' | 'pending';
  side?: 'yes' | 'no';
  conf?: number;
  reading?: string;
  lockedAt?: string;
  nudged: boolean;
}

export interface TodayVM {
  day: PublicDay;
  phase: Phase;
  you?: Entry;
  picksRevealed: boolean;
  readingsRevealed: boolean;
  split?: { yes: number; no: number };
  crew: PublicCrewRow[];
  lockedCount: number;
  youAppealed: boolean;
  dayNumber: number;
}

export interface AppVM {
  serverNow: string;
  demo: boolean;
  feed: string;
  me: (PublicMember & { isAdmin: boolean }) | null;
  groups: Array<Pick<Group, 'id' | 'name' | 'inviteCode' | 'commissionerId'> & { size: number }>;
  group: (Pick<Group, 'id' | 'name' | 'inviteCode' | 'commissionerId'> & { member: boolean }) | null;
  today: TodayVM | null;
  nextOpensAt: string;
  stats: Stats | null;
  receipts: Receipt[];
  ladder: LadderRow[];
  pushKey: string;
}

export const publicDay = (d: DayCall): PublicDay => ({
  id: d.id, date: d.date, question: d.question, opensAt: d.opensAt, resolvesAt: d.resolvesAt,
  sourceSpec: d.sourceSpec, resolution: d.resolution, corrected: d.resolutionHistory.length > 1,
});

const pub = (m: { id: string; name: string; handle: string }): PublicMember => ({ id: m.id, name: m.name, handle: m.handle });

export function buildVM(
  s: LedgerState,
  viewer: { id: string; isAdmin: boolean } | null,
  opts: { groupId?: string; inviteCode?: string; now: Date; demo: boolean; feed: string; pushKey: string },
): AppVM {
  const now = opts.now;
  const meM = viewer ? s.members.find((m) => m.id === viewer.id) : undefined;
  const mine = meM ? s.groups.filter((g) => g.memberIds.includes(meM.id)) : [];
  const invited = opts.inviteCode ? s.groups.find((g) => g.inviteCode.toUpperCase() === opts.inviteCode!.toUpperCase()) : undefined;
  const g = invited || (opts.groupId && mine.find((x) => x.id === opts.groupId)) || mine[0] || null;
  const viewerId = meM?.id ?? '';
  const day = currentDay(s, now);

  let today: TodayVM | null = null;
  if (day) {
    const v = dayView(s, day, viewerId, g?.id ?? '', now);
    const sorted = [...s.days].sort((a, b) => a.date.localeCompare(b.date));
    today = {
      day: publicDay(day),
      phase: v.phase,
      you: v.you,
      picksRevealed: v.picksRevealed,
      readingsRevealed: v.readingsRevealed,
      split: v.split,
      crew: v.crew.map((c) => ({ ...c, member: pub(c.member) })),
      lockedCount: v.lockedCount,
      youAppealed: day.appeals.some((a) => a.memberId === viewerId),
      dayNumber: sorted.findIndex((d) => d.id === day.id) + 1,
    };
  }

  return {
    serverNow: now.toISOString(),
    demo: opts.demo,
    feed: opts.feed,
    me: meM ? { ...pub(meM), isAdmin: !!viewer?.isAdmin } : null,
    groups: mine.map((x) => ({ id: x.id, name: x.name, inviteCode: x.inviteCode, commissionerId: x.commissionerId, size: x.memberIds.length })),
    group: g ? { id: g.id, name: g.name, inviteCode: g.inviteCode, commissionerId: g.commissionerId, member: !!meM && g.memberIds.includes(meM.id) } : null,
    today,
    nextOpensAt: windowFor(nextMarketDay(etDate(now))).opensAt,
    stats: meM ? statsFor(s, meM.id, now) : null,
    receipts: meM ? receiptsFor(s, meM.id) : [],
    // Records are public by default (spec §3.9): the ladder is visible to invite viewers.
    ladder: g ? ladder(s, g.id, now) : [],
    pushKey: opts.pushKey,
  };
}

export interface ProfileVM {
  member: PublicMember;
  stats: Stats;
  /** Resolved calls only — nothing from an open window is ever public. */
  receipts: Receipt[];
  since: string | null;
  isYou: boolean;
}

/** The public record (spec §3.9: public by default). */
export function buildProfile(s: LedgerState, handle: string, viewerId: string | null, now: Date): ProfileVM | null {
  const m = s.members.find((x) => x.handle === handle.toLowerCase());
  if (!m) return null;
  const receipts = receiptsFor(s, m.id);
  return {
    member: pub(m),
    stats: statsFor(s, m.id, now),
    receipts,
    since: receipts.length ? receipts[receipts.length - 1].date : null,
    isYou: viewerId === m.id,
  };
}
