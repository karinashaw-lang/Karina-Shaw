import { useState } from 'react';
import { useVM } from '../store';
import { Button, Card } from './kit';

/** Crew name under the wordmark; a switcher when you're in more than one. */
export function CrewPicker() {
  const { vm, actions } = useVM();
  if (!vm.group) return <div className="meta mt-1">{vm.me ? 'No crew yet' : 'Watching'}</div>;
  if (vm.groups.length < 2) return <div className="meta mt-1 truncate">{vm.group.name}</div>;
  return (
    <select
      value={vm.group.id}
      onChange={(e) => actions.setGroup(e.target.value)}
      className="meta mt-1 max-w-full bg-transparent outline-none"
      aria-label="Crew"
    >
      {vm.groups.map((g) => <option key={g.id} value={g.id} className="bg-ink">{g.name}</option>)}
    </select>
  );
}

/** Create a crew (you become its commissioner) or join one by code. */
export function CrewManager() {
  const { vm, actions } = useVM();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const input = 'min-w-0 flex-1 rounded-lg border border-line bg-ink px-3 py-2 text-sm outline-none focus:border-teal/60';
  return (
    <Card>
      <div className="meta">Crews</div>
      {vm.groups.length === 0 && (
        <p className="mt-2 text-sm text-mute">Run a group chat? Start a crew and drop the invite link in it. You're the commissioner.</p>
      )}
      <ul className="mt-2 space-y-1">
        {vm.groups.map((g) => (
          <li key={g.id} className="flex items-center justify-between text-sm">
            <button className={g.id === vm.group?.id ? 'text-acid' : ''} onClick={() => actions.setGroup(g.id)}>{g.name}</button>
            <span className="meta">{g.size} · {g.commissionerId === vm.me?.id ? 'commissioner' : g.inviteCode}</span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input className={input} value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="New crew name" />
        <Button tone="ghost" className="px-3 py-2 text-xs" disabled={name.trim().length < 2} onClick={async () => { if (await actions.createGroup(name.trim())) setName(''); }}>Start</Button>
      </div>
      <div className="mt-2 flex gap-2">
        <input className={`${input} num uppercase`} value={code} maxLength={16} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Invite code" />
        <Button tone="ghost" className="px-3 py-2 text-xs" disabled={code.length < 4} onClick={async () => { if (await actions.joinGroup(code)) setCode(''); }}>Join</Button>
      </div>
    </Card>
  );
}
