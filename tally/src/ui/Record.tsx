import type { GridCell, Stats } from '../domain/stats';
import { Card, fmtDate, Pts } from './kit';

const cellColor: Record<GridCell['status'], string> = {
  won: 'bg-acid',
  lost: 'bg-loss',
  pending: 'bg-teal/60',
  out: 'bg-panel2 border border-loss/40',
  off: 'bg-panel2/40',
  future: 'bg-transparent',
};

/** Career points, record, hit rate, streak — the number. */
export function NumberCard({ s, live = true }: { s: Stats; live?: boolean }) {
  return (
    <Card className="text-center">
      <div className="meta">Career points</div>
      <Pts n={s.pts} className="block text-6xl font-bold" />
      <div className="mt-4 grid grid-cols-3 divide-x divide-line">
        <Stat label="Record" value={`${s.w}–${s.l}`} />
        <Stat label="Hit rate" value={s.hitRate === null ? '—' : `${Math.round(s.hitRate * 100)}%`} />
        <Stat label="Streak / best" value={`${s.streak}/${s.best}`} accent={live && s.streakAtRisk ? 'text-acid urgent' : 'text-teal'} />
      </div>
      {live && s.streakAtRisk && <div className="meta mt-3 text-acid">Streak on the line — window is open</div>}
    </Card>
  );
}

/** 35-day show-up grid: won / lost / sat out. */
export function ShowupGrid({ s }: { s: Stats }) {
  return (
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
