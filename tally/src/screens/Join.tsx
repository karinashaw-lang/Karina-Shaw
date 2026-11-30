import { useEffect } from 'react';
import { useStore } from '../store';
import { Button, Card, Pts } from '../ui/kit';

/** Invite landing: viewing a crew requires no account. */
export function Join({ code, go }: { code: string; go: (r: string) => void }) {
  const { vm, actions } = useStore();
  useEffect(() => {
    // Signed-in members join immediately; viewers carry the code into signup.
    actions.setInvite(code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);
  const group = vm?.group?.inviteCode.toUpperCase() === code.toUpperCase() ? vm.group : null;
  if (!vm) return null;
  if (!group) return <Card className="mt-6"><p>That invite code doesn't match a crew.</p></Card>;
  const comm = vm.ladder.find((r) => r.memberId === group.commissionerId);
  const already = group.member;
  return (
    <div className="space-y-3 pt-6">
      <div className="meta">You're invited{comm ? ` by ${comm.name}` : ''}</div>
      <div className="text-3xl leading-tight font-bold">{group.name}</div>
      <p className="text-mute">One market question a day at 3:45 PM ET. Lock your call before the bell. Every result goes on the permanent record.</p>
      <Card className="p-0">
        <div className="meta px-4 pt-4 pb-2">Top of the ladder</div>
        <ol className="divide-y divide-line border-t border-line">
          {vm.ladder.slice(0, 5).map((r, i) => (
            <li key={r.memberId} className="flex items-center gap-3 px-4 py-2.5">
              <span className="num w-5 text-sm text-mute">{i + 1}</span>
              <a href={`#/u/${r.handle}`} className="flex-1">{r.name}</a>
              <span className="num text-xs text-mute">{r.w}–{r.l}</span>
              <Pts n={r.pts} className="w-14 text-right text-sm font-bold" />
            </li>
          ))}
        </ol>
      </Card>
      {vm.me && !already ? (
        <Button className="w-full" onClick={async () => { if (await actions.joinGroup(code)) go('/'); }}>Join {group.name}</Button>
      ) : (
        <Button className="w-full" onClick={() => { if (already) actions.setInvite(undefined); go('/'); }}>See today's question</Button>
      )}
      {!vm.me && <p className="meta text-center normal-case">No account needed to watch. You'll claim a seat when you lock.</p>}
    </div>
  );
}
