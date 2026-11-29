import { useVM } from '../store';
import { Br, Button, fmtDate } from './kit';
import { useShare } from './useShare';

/** The Verdict Moment: full-screen, the first time you see a resolved call. */
export function VerdictOverlay() {
  const { vm, now, seen, actions } = useVM();
  const share = useShare();
  if (!vm.me || !vm.stats) return null;
  // The moment is for fresh verdicts (last 12h); everything older lives in Receipts.
  const pending = vm.receipts.filter((r) => !seen.includes(r.dayCallId) && now.getTime() - Date.parse(r.at) < 12 * 3600_000);
  const r = pending[0];
  if (!r) return null;
  const won = r.verdict === 'called';
  const s = vm.stats;
  const dismiss = () => actions.markSeen(vm.receipts.map((p) => p.dayCallId));
  const accent = won ? 'var(--color-acid)' : 'var(--color-loss)';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/90 p-4 backdrop-blur-sm">
      <div
        className="pop w-full max-w-md rounded-2xl p-[3px]"
        style={{ background: `linear-gradient(140deg, ${accent}, var(--color-teal) 70%)` }}
      >
        <div className="rounded-[14px] bg-ink px-6 pt-6 pb-5 text-center">
          <div className="meta">{fmtDate(r.date)} · Reality votes</div>
          <p className="mt-3 text-lg leading-snug text-fg/90">{r.question}</p>
          <div className="mt-5 meta">Reality says</div>
          <div className={`num text-5xl font-bold ${r.outcome === 'yes' ? 'text-teal' : 'text-loss'}`}>{r.outcome.toUpperCase()}</div>
          <div className="mt-5 text-[44px] leading-none font-bold tracking-tight" style={{ color: accent }}>
            {won ? 'CALLED IT' : 'YOU ATE IT'}
          </div>
          <div className="num mt-3 text-4xl font-bold" style={{ color: accent }}>
            {r.delta > 0 ? '+' : '−'}{Math.abs(r.delta)} <span className="text-xl">PTS</span>
          </div>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Br>YOU {r.side.toUpperCase()}</Br>
            <Br>CONF {r.conf}%</Br>
            <Br>REC {s.w}–{s.l}</Br>
          </div>
          <div className="mt-5 rounded-lg border border-line bg-panel py-3">
            <div className="num text-2xl font-bold text-teal">{s.streak}-DAY STREAK</div>
            <div className="meta mt-1">Streak lives — you showed up</div>
          </div>
          <div className="mt-5 grid gap-2">
            <Button onClick={() => share(r)}>Share receipt</Button>
            <Button tone="ghost" onClick={dismiss}>See you tomorrow</Button>
          </div>
          <div className="meta mt-3">Next call {new Date(vm.nextOpensAt).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' })} · 3:45 PM ET</div>
        </div>
      </div>
    </div>
  );
}
