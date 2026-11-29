import { useState } from 'react';
import { useStore } from '../store';
import { Button } from './kit';

/** Accounts-lite: phone → SMS code → (new users) name. Signup only happens when you want to lock. */
export function SignInSheet({ onDone, onCancel, reason }: { onDone: () => void; onCancel: () => void; reason?: string }) {
  const { actions } = useStore();
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = useState('');
  const [normalized, setNormalized] = useState('');
  const [existing, setExisting] = useState(false);
  const [devCode, setDevCode] = useState<string>();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const input = 'mt-3 w-full rounded-lg border border-line bg-ink p-3 outline-none focus:border-teal/60';

  const send = async () => {
    setBusy(true);
    const r = await actions.authStart(phone);
    setBusy(false);
    if (!r) return;
    setNormalized(r.phone);
    setExisting(r.existing);
    setDevCode(r.devCode);
    setStep('code');
  };
  const verify = async () => {
    setBusy(true);
    const r = await actions.authVerify(normalized, code, existing ? undefined : name.trim());
    setBusy(false);
    if (r) onDone();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/80 backdrop-blur-sm" onClick={onCancel}>
      <div className="rise w-full max-w-md rounded-t-2xl border-t border-line bg-panel p-5 pb-8" onClick={(e) => e.stopPropagation()}>
        <div className="text-xl font-bold">Claim your seat</div>
        <p className="mt-1 text-sm text-mute">{reason ?? 'Watching is free. To lock a call, put your name on it — it goes on the permanent record.'}</p>
        {step === 'phone' ? (
          <>
            <input autoFocus type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" className={input} />
            <p className="meta mt-2 normal-case">We text you a 6-digit code. One account per phone.</p>
            <Button className="mt-4 w-full" disabled={busy || phone.replace(/\D/g, '').length < 8} onClick={send}>Text me a code</Button>
          </>
        ) : (
          <>
            <input
              autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="6-digit code" className={`${input} num tracking-[.4em]`}
            />
            {devCode && <p className="meta mt-2 normal-case text-acid">Dev mode (no SMS provider): your code is {devCode}</p>}
            {!existing && (
              <input value={name} onChange={(e) => setName(e.target.value.slice(0, 24))} placeholder="Your name (public)" className={input} />
            )}
            <Button className="mt-4 w-full" disabled={busy || code.length !== 6 || (!existing && name.trim().length < 2)} onClick={verify}>
              {existing ? 'Sign in' : 'Join'}
            </Button>
            <button className="meta mt-3 w-full text-center" onClick={() => setStep('phone')}>Use a different number</button>
          </>
        )}
      </div>
    </div>
  );
}
