import type { AppVM } from '../server/vm';
import type { LedgerState } from './domain/types';

export type { AppVM, TodayVM, PublicCrewRow, ProfileVM } from '../server/vm';
import type { ProfileVM } from '../server/vm';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function req<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (json as { error?: string }).error ?? `Request failed (${res.status})`);
  return json as T;
}

export interface AdminLedger { ledger: LedgerState; now: string; feed: string; feedError: { at: string; message: string } | null; failing: string[]; demo: boolean; graceMin: number }

export const api = {
  state: (q: { group?: string; invite?: string }) => {
    const p = new URLSearchParams();
    if (q.group) p.set('group', q.group);
    if (q.invite) p.set('invite', q.invite);
    return req<AppVM>(`/api/state${p.size ? `?${p}` : ''}`);
  },
  profile: (handle: string) => req<ProfileVM>(`/api/profile/${encodeURIComponent(handle)}`),
  authStart: (phone: string) => req<{ phone: string; existing: boolean; devCode?: string }>('/api/auth/start', { phone }),
  authVerify: (b: { phone: string; code: string; name?: string; invite?: string }) => req<AppVM>('/api/auth/verify', b),
  logout: () => req('/api/auth/logout', {}),
  lock: (b: { dayId: string; side: 'yes' | 'no'; conf: number; reading?: string }) => req<AppVM>('/api/lock', b),
  nudge: (dayId: string, targetId: string) => req<AppVM>('/api/nudge', { dayId, targetId }),
  track: (kind: 'open' | 'share' | 'invite', dayId?: string) => req('/api/track', { kind, dayId }),
  appeal: (dayId: string, note: string) => req<AppVM>('/api/appeal', { dayId, note }),
  createGroup: (name: string) => req<{ groupId: string }>('/api/groups', { name }),
  joinGroup: (code: string) => req<{ groupId: string }>('/api/groups/join', { code }),
  pushSubscribe: (subscription: PushSubscriptionJSON) => req('/api/push/subscribe', { subscription }),
  pushUnsubscribe: (endpoint: string) => req('/api/push/unsubscribe', { endpoint }),
  admin: {
    ledger: () => req<AdminLedger>('/api/admin/ledger'),
    question: (b: unknown) => req('/api/admin/question', b),
    resolve: (b: unknown) => req('/api/admin/resolve', b),
    correct: (b: unknown) => req('/api/admin/correct', b),
    closeAppeals: (dayId: string) => req('/api/admin/appeals/close', { dayId }),
    retryFeed: (dayId: string) => req('/api/admin/retry-feed', { dayId }),
  },
  demo: {
    clock: (b: { date: string; h: number; m: number; s?: number } | { real: true }) => req<AppVM>('/api/demo/clock', b),
    reset: () => req('/api/demo/reset', {}),
    failing: (tickers: string[]) => req('/api/demo/failing', { tickers }),
  },
};
