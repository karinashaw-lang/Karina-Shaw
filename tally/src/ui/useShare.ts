import type { Receipt } from '../domain/types';
import { useVM } from '../store';
import { shareReceipt } from './share';

export function useShare() {
  const { vm, actions, toast } = useVM();
  return async (r: Receipt) => {
    const s = vm.stats;
    if (!s || !vm.me) return;
    const res = await shareReceipt(r, { w: s.w, l: s.l, pts: s.pts, streak: s.streak, name: vm.me.name, handle: vm.me.handle });
    if (res === 'cancelled') return;
    actions.trackShare(r.dayCallId);
    toast(res === 'shared' ? 'Receipt shared' : 'Receipt saved · caption copied', 'ok');
  };
}
