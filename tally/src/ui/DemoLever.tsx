import { useState } from 'react';
import { etDate, isMarketDay, nextMarketDay } from '../domain/time';
import { useVM } from '../store';

/** Demo lever (demo servers only): move the server's clock through the daily ritual. */
export function DemoLever() {
  const { now, actions, vm } = useVM();
  const [open, setOpen] = useState(false);
  const today = etDate(now);
  const day = vm.today?.day.date ?? (isMarketDay(today) ? today : nextMarketDay(today));
  const simulated = Math.abs(now.getTime() - Date.now()) > 5000;
  const btn = 'num rounded-md border border-line bg-panel2 px-2.5 py-2 text-xs text-fg hover:border-teal/60';
  const jump = (date: string, h: number, m: number, s = 0) => actions.demoClock({ date, h, m, s });
  return (
    <div className="mt-6 rounded-xl border border-dashed border-line p-3">
      <button className="meta flex w-full items-center justify-between" onClick={() => setOpen(!open)}>
        <span>Demo lever {simulated && <span className="text-acid">· simulated clock</span>}</span>
        <span>{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button className={btn} onClick={() => jump(day, 15, 44, 50)}>{day} 3:44:50</button>
          <button className={btn} onClick={() => jump(day, 15, 52)}>Mid-window 3:52</button>
          <button className={btn} onClick={() => jump(day, 15, 59, 50)}>Last 10s 3:59:50</button>
          <button className={btn} onClick={() => jump(day, 16, 0, 2)}>Close 4:00 → resolve</button>
          <button className={btn} onClick={() => jump(nextMarketDay(day), 15, 44, 50)}>Next day 3:44:50</button>
          <button className={btn} onClick={() => actions.demoClock({ real: true })}>Real time</button>
          {vm.me?.isAdmin && <a className={`${btn} text-center`} href="#/admin">Admin console</a>}
          {vm.me?.isAdmin && (
            <button className={`${btn} text-loss`} onClick={() => confirm('Reset all demo data for everyone?') && actions.demoReset()}>Reset demo</button>
          )}
        </div>
      )}
    </div>
  );
}
