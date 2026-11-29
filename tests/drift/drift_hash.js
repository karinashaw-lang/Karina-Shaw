// MVP Step 12.1: proves the one piece of send-drift-alerts/index.ts's
// logic that's pure, dependency-free comparison code -- computeClauseDrift()/
// driftHash() in supabase/functions/_shared/drift_detection.mjs --
// actually detects drift against the compact {id, checkedDate, status}
// snapshot public.agreements.clause_snapshot holds, produces a stable
// fingerprint of it, and never re-flags the same already-alerted
// change while still catching a genuinely new one. This is the "focused
// unit test for the drift-hash comparison logic" the step's own
// acceptance criteria ask for; it's also as close as this sandbox can
// get to the function's own egress-policy-blocked path (see that
// file's header comment and DECISIONS.md) -- exercising the real
// imported module, not a reimplementation of it, the same
// "parity, not a copy" approach test_document_engine_parity.js takes
// for document_engine.mjs.
//
//   node tests/drift/drift_hash.js
const path = require('path');

const checks = [];
function check(name, cond, detail) {
  checks.push({ name, ok: !!cond, detail });
}

async function main() {
  const moduleUrl = 'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/drift_detection.mjs');
  const { computeClauseDrift, driftHash, hashString } = await import(moduleUrl);

  // ---- a seeded snapshot against an unchanged live bundle: no drift ----
  const snapshot = [
    { id: 'at_will', checkedDate: '2026-08-29', status: 'verified' },
    { id: 'meal_breaks', checkedDate: '2026-05-01', status: 'verified' },
  ];
  const liveUnchanged = [
    { id: 'at_will', title: 'At-Will Employment', checkedDate: '2026-08-29', status: 'verified' },
    { id: 'meal_breaks', title: 'Meal and Rest Breaks', checkedDate: '2026-05-01', status: 'verified' },
  ];
  const noDrift = computeClauseDrift(snapshot, liveUnchanged);
  check('unchanged bundle produces no drift', noDrift.length === 0, JSON.stringify(noDrift));

  // ---- a changed bundle: detects drift, on the right clause only ----
  const liveChanged = [
    { id: 'at_will', title: 'At-Will Employment', checkedDate: '2026-11-15', status: 'adversarially-checked' },
    { id: 'meal_breaks', title: 'Meal and Rest Breaks', checkedDate: '2026-05-01', status: 'verified' },
  ];
  const drift1 = computeClauseDrift(snapshot, liveChanged);
  check('changed bundle detects exactly one drifted clause', drift1.length === 1, JSON.stringify(drift1));
  check('drifted clause is the one that actually changed (at_will)', drift1[0] && drift1[0].id === 'at_will', JSON.stringify(drift1));
  check('drift reports both the old and new checkedDate', drift1[0] && drift1[0].oldCheckedDate === '2026-08-29' && drift1[0].newCheckedDate === '2026-11-15', JSON.stringify(drift1));
  check('drift reports both the old and new status', drift1[0] && drift1[0].oldStatus === 'verified' && drift1[0].newStatus === 'adversarially-checked', JSON.stringify(drift1));
  check('drift is not marked removed when the clause still exists', drift1[0] && drift1[0].removed === false, JSON.stringify(drift1));

  // ---- a clause no longer in the live bundle at all: reported as removed ----
  const liveWithoutMealBreaks = [
    { id: 'at_will', title: 'At-Will Employment', checkedDate: '2026-08-29', status: 'verified' },
  ];
  const driftRemoved = computeClauseDrift(snapshot, liveWithoutMealBreaks);
  const removedEntry = driftRemoved.find(c => c.id === 'meal_breaks');
  check('a clause missing from the live bundle is reported, marked removed', !!removedEntry && removedEntry.removed === true, JSON.stringify(driftRemoved));

  // ---- the hash is stable for the identical drift, computed twice ----
  const hashA = driftHash(computeClauseDrift(snapshot, liveChanged));
  const hashB = driftHash(computeClauseDrift(snapshot, liveChanged));
  check('driftHash is stable across two computations of the same drift', hashA === hashB, `${hashA} vs ${hashB}`);
  check('driftHash is a hex string (hashString\'s own format)', /^[0-9a-f]{8}$/.test(hashA), hashA);

  // ---- the core send-drift-alerts dedup rule: same already-alerted ----
  // drift (hash matches agreements.last_drift_alert_hash) must not
  // produce a new alert; this is the exact check that function's own
  // loop makes before sending.
  const storedHash = hashA; // what last_drift_alert_hash would hold after the first send
  const recomputedSameRun = driftHash(computeClauseDrift(snapshot, liveChanged));
  check('repeat of the exact same already-alerted drift does not re-send', recomputedSameRun === storedHash, `${recomputedSameRun} vs ${storedHash}`);

  // ---- but a NEW, different change after that must still alert ----
  const liveSecondChange = [
    { id: 'at_will', title: 'At-Will Employment', checkedDate: '2026-11-15', status: 'adversarially-checked' },
    { id: 'meal_breaks', title: 'Meal and Rest Breaks', checkedDate: '2026-12-01', status: 'verified' }, // newly changed too
  ];
  const hashAfterSecondChange = driftHash(computeClauseDrift(snapshot, liveSecondChange));
  check('a further, different drift after the first produces a different hash (would be re-sent)', hashAfterSecondChange !== storedHash, `${hashAfterSecondChange} vs ${storedHash}`);

  // ---- an empty/missing snapshot (never synced) reports no drift, not an error ----
  check('empty clause_snapshot reports no drift', computeClauseDrift([], liveChanged).length === 0, '');
  check('undefined clause_snapshot reports no drift rather than throwing', computeClauseDrift(undefined, liveChanged).length === 0, '');

  // ---- hashString itself: same text, same hash; different text, different hash ----
  check('hashString is deterministic', hashString('a') === hashString('a'), '');
  check('hashString distinguishes different input', hashString('a') !== hashString('b'), '');

  const failed = checks.filter(c => !c.ok);
  checks.forEach(c => console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}${!c.ok ? ' -- ' + c.detail : ''}`));
  console.log(`\n${checks.length - failed.length}/${checks.length} drift-hash checks passed.`);
  if (failed.length) process.exit(1);
  console.log('drift hash checks passed');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
