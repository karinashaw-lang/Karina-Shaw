import { useStore, useRoute } from './store';
import { Admin } from './screens/Admin';
import { Join } from './screens/Join';
import { Profile } from './screens/Profile';
import { Receipts } from './screens/Receipts';
import { Today } from './screens/Today';
import { You } from './screens/You';
import { BottomNav, Toasts } from './ui/chrome';
import { VerdictOverlay } from './ui/VerdictOverlay';

export function App() {
  const [route, go] = useRoute();
  const { vm, loadError } = useStore();
  const join = route.match(/^\/join\/([\w-]+)/);
  const profile = route.match(/^\/u\/([a-z0-9_]+)/);
  const isAdmin = route === '/admin';
  return (
    <div className="grain min-h-screen">
      <Toasts />
      <main className={`mx-auto max-w-md px-4 ${isAdmin ? 'pb-8' : 'pb-28'}`}>
        {!vm ? (
          <div className="pt-24 text-center">
            <div className="text-[28px] font-bold">TALLY<span className="text-acid">.</span></div>
            <div className="meta mt-2">{loadError ? `Can't reach Tally — ${loadError}` : 'Loading the ledger…'}</div>
          </div>
        ) : join ? <Join code={join[1]} go={go} /> :
          profile ? <Profile handle={profile[1]} go={go} /> :
          isAdmin ? <Admin /> :
          route === '/receipts' ? <Receipts /> :
          route === '/you' ? <You /> :
          <Today />}
      </main>
      {vm && !isAdmin && !join && <BottomNav route={route} go={go} />}
      {vm && !isAdmin && <VerdictOverlay />}
    </div>
  );
}
