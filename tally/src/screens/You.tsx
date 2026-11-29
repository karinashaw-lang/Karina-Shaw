import { useEffect, useState } from 'react';
import type { GridCell } from '../domain/stats';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../push';
import { useVM } from '../store';
import { CrewManager } from '../ui/Crews';
import { Button, Card, fmtDate, Pts } from '../ui/kit';
import { SignInSheet } from '../ui/SignIn';

const cellColor: Record<GridCell['status'], string> = {
  won: 'bg-acid',
  lost: 'bg-loss',
  pending: 'bg-teal/60',
  out: 'bg-panel2 border border-loss/40',
  off: 'bg-panel2/40',
  future: 'bg-transparent',
};

export function You() {
  const { vm, actions } = useVM();
  const [signIn, setSignIn] = useState(false);
  if (!vm.me || !vm.stats) {
    return (
      <div className="space-y-3 pt-6">
        <div className="text-[28px] leading-none font-bold">Your number</div>
        <p className="text-mute">Career points, record, hit rate, streak. Public by default. It starts with one call.</p>
        <Button className="w-full" onClick={() => setSignIn(true)}>Sign in with your phone</Button>
        {signIn && <SignInSheet reason="Sign in to see your record." onDone={() => setSignIn(false)} onCancel={() => setSignIn(false)} />}
      </div>
    );
  }
  const me = vm.me;
  const s = vm.stats;
  const rows = vm.ladder;
  const group = vm.group;
  const invite = group ? `${location.origin}${location.pathname}#/join/${group.inviteCode}` : '';
  const rank = rows.findIndex((r) => r.memberId === me.id) + 1;

  const copyInvite = async () => {
    try { await navigator.clipboard.writeText(invite); } catch { /* ignore */ }
    actions.trackInvite();
    actions.run(async () => undefined, 'Invite link copied');
  };

  return (
    <div className="space-y-3">
      <header className="flex items-end justify-between pt-2">
        <div>
          <div className="text-[28px] leading-none font-bold">{me.name}</div>
          <div className="meta mt-1 normal-case">@{me.handle} · public record</div>
        </div>
        {rank > 0 && <div className="num text-right text-sm text-mute">#{rank} of {rows.length}</div>}
      </header>

      <Card className="text-center">
        <div className="meta">Career points</div>
        <Pts n={s.pts} className="block text-6xl font-bold" />
        <div className="mt-4 grid grid-cols-3 divide-x divide-line">
          <Stat label="Record" value={`${s.w}–${s.l}`} />
          <Stat label="Hit rate" value={s.hitRate === null ? '—' : `${Math.round(s.hitRate * 100)}%`} />
          <Stat label="Streak / best" value={`${s.streak}/${s.best}`} accent={s.streakAtRisk ? 'text-acid urgent' : 'text-teal'} />
        </div>
        {s.streakAtRisk && <div className="meta mt-3 text-acid">Streak on the line — window is open</div>}
      </Card>

      <Card>
        <div className="flex items-center justify-between">
          <div className="meta">Last 35 days</div>
          <div className="meta flex gap-3">
            <span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-acid" />won</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-sm bg-loss" />lost</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-sm border border-loss/40" />sat out</span>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-7 gap-1.5">
          {s.grid.map((c) => (
            <div key={c.date} title={`${fmtDate(c.date)} · ${c.status}`} className={`aspect-square rounded-[4px] ${cellColor[c.status]}`} />
          ))}
        </div>
      </Card>

      {group && (
        <Card className="p-0">
          <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
            <div className="meta truncate">{group.name} · ladder</div>
            <button onClick={copyInvite} className="meta shrink-0 text-teal">Copy invite</button>
          </div>
          <ol className="divide-y divide-line border-t border-line">
            {rows.map((r, i) => (
              <li key={r.memberId} className={`flex items-center gap-3 px-4 py-2.5 ${r.memberId === me.id ? 'bg-acid/5' : ''}`}>
                <span className="num w-6 text-sm text-mute">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">
                  {r.name}
                  {group.commissionerId === r.memberId && <span className="meta ml-2">[COMM]</span>}
                </span>
                <span className="num w-14 text-right text-xs text-mute">{r.w}–{r.l}</span>
                <span className="num w-10 text-right text-xs text-teal">{r.streak}d</span>
                <Pts n={r.pts} className="w-14 text-right text-sm font-bold" />
              </li>
            ))}
          </ol>
        </Card>
      )}

      <CrewManager />
      <PushToggle />

      <div className="flex justify-between px-1">
        {me.isAdmin ? <a href="#/admin" className="meta text-teal">Admin console</a> : <span />}
        <button className="meta" onClick={() => actions.logout()}>Sign out</button>
      </div>
      <p className="meta pt-2 text-center normal-case">The record is the only status. Tally scores picks — it never gives advice.</p>
    </div>
  );
}

function PushToggle() {
  const { vm, toast } = useVM();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { currentSubscription().then((s) => setOn(!!s)); }, []);
  if (!pushSupported()) {
    return (
      <Card>
        <div className="meta">3:45 alerts</div>
        <p className="mt-1 text-sm text-mute">This browser can't receive push. On iPhone: Share → Add to Home Screen, then open Tally from there.</p>
      </Card>
    );
  }
  const toggle = async () => {
    if (on) {
      await disablePush();
      setOn(false);
      return toast('Alerts off', 'info');
    }
    try {
      const r = await enablePush(vm.pushKey);
      if (r === 'on') { setOn(true); toast('Alerts on — see you at 3:45', 'ok'); }
      else toast(r === 'denied' ? 'Notifications are blocked in browser settings' : 'Push not supported here', 'err');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not enable alerts', 'err');
    }
  };
  return (
    <Card className="flex items-center justify-between">
      <div>
        <div className="meta">3:45 alerts</div>
        <p className="mt-1 text-sm text-mute">The drop, crew nudges, and your verdict.</p>
      </div>
      <button
        onClick={toggle} disabled={on === null}
        className={`btn rounded-md px-3 py-2 text-xs font-bold tracking-wider uppercase ${on ? 'bg-acid text-ink' : 'border border-line bg-panel2 text-fg'}`}
      >
        {on ? 'On' : 'Turn on'}
      </button>
    </Card>
  );
}

function Stat({ label, value, accent = 'text-fg' }: { label: string; value: string; accent?: string }) {
  return (
    <div className="px-2">
      <div className={`num text-xl font-bold ${accent}`}>{value}</div>
      <div className="meta mt-0.5">{label}</div>
    </div>
  );
}
