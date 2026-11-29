import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type AppVM } from './api';

export interface Toast { id: number; text: string; tone: 'ok' | 'err' | 'info' }

const INVITE_KEY = 'tally.invite';
const GROUP_KEY = 'tally.group';
const seenKey = (memberId: string) => `tally.seen.${memberId}`;

function useStoreValue() {
  const [vm, setVm] = useState<AppVM | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [skew, setSkew] = useState(0);
  const [nowMs, setNowMs] = useState(Date.now());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [groupId, setGroupIdState] = useState<string | undefined>(() => localStorage.getItem(GROUP_KEY) ?? undefined);
  const [invite, setInviteState] = useState<string | undefined>(() => sessionStorage.getItem(INVITE_KEY) ?? undefined);
  const [seen, setSeen] = useState<string[]>([]);
  const q = useRef({ groupId, invite });
  q.current = { groupId, invite };

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3000);
  }, []);

  const accept = useCallback((next: AppVM) => {
    setVm(next);
    setSkew(Date.parse(next.serverNow) - Date.now());
    setLoadError(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      accept(await api.state({ group: q.current.groupId, invite: q.current.invite }));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [accept]);

  useEffect(() => {
    refresh();
    const poll = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 3000);
    const tick = setInterval(() => setNowMs(Date.now()), 500);
    const vis = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(poll); clearInterval(tick); document.removeEventListener('visibilitychange', vis); };
  }, [refresh]);

  useEffect(() => { refresh(); }, [groupId, invite, refresh]);

  const meId = vm?.me?.id;
  useEffect(() => {
    if (!meId) return setSeen([]);
    const raw = localStorage.getItem(seenKey(meId));
    if (raw) return setSeen(JSON.parse(raw));
    // First time on this device: past verdicts are history, not moments.
    setSeen([]);
  }, [meId]);

  /** Run an API call; errors become toasts. */
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
      try {
        const out = await fn();
        if (out && typeof out === 'object' && 'serverNow' in (out as object)) accept(out as unknown as AppVM);
        else await refresh();
        if (ok) toast(ok, 'ok');
        return out;
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), 'err');
        if (e instanceof ApiError && e.status === 401) await refresh();
        return undefined;
      }
    },
    [accept, refresh, toast],
  );

  const setGroup = (id: string) => {
    localStorage.setItem(GROUP_KEY, id);
    setGroupIdState(id);
  };
  const setInvite = (code: string | undefined) => {
    if (code) sessionStorage.setItem(INVITE_KEY, code);
    else sessionStorage.removeItem(INVITE_KEY);
    setInviteState(code);
  };

  const actions = {
    refresh,
    lock: (dayId: string, side: 'yes' | 'no', conf: number, reading?: string) => run(() => api.lock({ dayId, side, conf, reading })),
    nudge: (dayId: string, targetId: string, name: string) => run(() => api.nudge(dayId, targetId), `Nudged ${name}`),
    trackOpen: (dayId: string) => api.track('open', dayId).catch(() => {}),
    trackShare: (dayId: string) => api.track('share', dayId).catch(() => {}),
    trackInvite: () => api.track('invite').catch(() => {}),
    appeal: (dayId: string, note: string) => run(() => api.appeal(dayId, note), 'Appeal filed — a human will review it'),
    authStart: (phone: string) => run(() => api.authStart(phone)),
    authVerify: async (phone: string, code: string, name?: string) => {
      const out = await run(() => api.authVerify({ phone, code, name, invite: q.current.invite }), 'Welcome to Tally');
      if (out) {
        if (out.group) setGroup(out.group.id);
        setInvite(undefined);
      }
      return out;
    },
    logout: async () => {
      await run(() => api.logout(), 'Signed out');
      localStorage.removeItem(GROUP_KEY);
      setGroupIdState(undefined);
    },
    createGroup: async (name: string) => {
      const out = await run(() => api.createGroup(name), 'Crew created — share the invite link');
      if (out) setGroup(out.groupId);
      return out;
    },
    joinGroup: async (code: string) => {
      const out = await run(() => api.joinGroup(code), 'Joined the crew');
      if (out) { setGroup(out.groupId); setInvite(undefined); }
      return out;
    },
    setGroup,
    setInvite,
    markSeen: (ids: string[]) => {
      if (!meId) return;
      const next = [...new Set([...seen, ...ids])];
      localStorage.setItem(seenKey(meId), JSON.stringify(next));
      setSeen(next);
    },
    demoClock: (b: { date: string; h: number; m: number; s?: number } | { real: true }) => run(() => api.demo.clock(b)),
    demoReset: async () => {
      await run(() => api.demo.reset(), 'Demo reset');
      localStorage.removeItem(GROUP_KEY);
      setGroupIdState(undefined);
    },
    run,
  };

  const now = useMemo(() => new Date(nowMs + skew), [nowMs, skew]);
  return { vm, loadError, now, toasts, toast, actions, seen, invite };
}

type Store = ReturnType<typeof useStoreValue>;
const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const value = useStoreValue();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider missing');
  return s;
}

/** Same as useStore, for screens that only render once the first state has loaded. */
export function useVM() {
  const s = useStore();
  if (!s.vm) throw new Error('VM not loaded');
  return { ...s, vm: s.vm };
}

export function useRoute(): [string, (r: string) => void] {
  const [r, setR] = useState(() => location.hash.slice(1) || '/');
  useEffect(() => {
    const on = () => setR(location.hash.slice(1) || '/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return [r, (to: string) => { location.hash = to; }];
}
