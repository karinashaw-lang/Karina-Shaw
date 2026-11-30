import { useEffect, useState } from 'react';
import { api, type ProfileVM } from '../api';
import { useStore } from '../store';
import { Br, Button, Card, fmtDate, Pts, SideTag } from '../ui/kit';
import { NumberCard, ShowupGrid } from '../ui/Record';
import { profileUrl } from '../ui/share';

/** Public record (spec §3.9: public by default). Viewable without an account. */
export function Profile({ handle, go }: { handle: string; go: (r: string) => void }) {
  const { toast, vm } = useStore();
  const [p, setP] = useState<ProfileVM | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () => api.profile(handle).then((x) => live && (setP(x), setError(null))).catch((e) => live && setError(e.message));
    load();
    const t = setInterval(load, 15_000);
    return () => { live = false; clearInterval(t); };
  }, [handle]);

  if (error) return <Card className="mt-6"><p>{error}</p></Card>;
  if (!p) return <div className="meta pt-24 text-center">Loading the record…</div>;

  const shown = all ? p.receipts : p.receipts.slice(0, 10);
  const copy = async () => {
    try { await navigator.clipboard.writeText(profileUrl(p.member.handle)); } catch { /* ignore */ }
    toast('Link copied', 'ok');
  };

  return (
    <div className="space-y-3 pb-4">
      <header className="flex items-end justify-between pt-2">
        <div className="min-w-0">
          <div className="meta">Tally · public record</div>
          <div className="truncate text-[28px] leading-tight font-bold">{p.member.name}</div>
          <div className="meta normal-case">@{p.member.handle}{p.since && ` · on the record since ${fmtDate(p.since)}`}</div>
        </div>
        <button onClick={copy} className="meta shrink-0 text-teal">Copy link</button>
      </header>

      <NumberCard s={p.stats} live={p.isYou} />
      <ShowupGrid s={p.stats} />

      <Card className="p-0">
        <div className="flex items-center justify-between px-4 pt-4 pb-2">
          <div className="meta">Every call, never edited</div>
          <div className="meta">{p.receipts.length} resolved</div>
        </div>
        {p.receipts.length === 0 && <p className="px-4 pb-4 text-sm text-mute">No resolved calls yet.</p>}
        <ul className="divide-y divide-line border-t border-line">
          {shown.map((r) => (
            <li key={r.dayCallId} className="px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="meta">{fmtDate(r.date)}</div>
                  <div className="text-sm leading-snug">{r.question}</div>
                </div>
                <Pts n={r.delta} className="text-base font-bold" />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <SideTag side={r.side} />
                <Br>CONF {r.conf}%</Br>
                <Br>REALITY {r.outcome.toUpperCase()}</Br>
              </div>
              {r.reading && <p className="mt-1 border-l-2 border-line pl-3 text-sm text-fg/75">“{r.reading}”</p>}
            </li>
          ))}
        </ul>
        {p.receipts.length > 10 && !all && (
          <button className="meta w-full border-t border-line py-3 text-teal" onClick={() => setAll(true)}>Show all {p.receipts.length}</button>
        )}
      </Card>

      {!vm?.me && (
        <Card className="text-center">
          <div className="text-lg font-bold">Think you can beat @{p.member.handle}?</div>
          <p className="mt-1 text-sm text-mute">One market question a day at 3:45 PM ET. Your calls go on a public record that can't be edited.</p>
          <Button className="mt-3 w-full" onClick={() => go('/')}>See today's question</Button>
        </Card>
      )}
      <p className="meta pt-2 text-center normal-case">Tally scores picks. It never gives advice.</p>
    </div>
  );
}
