// MVP_BUILD_PLAN.md Step 18C acceptance: "two seeded roommates can
// split expenses, mark payments, receive rent reminders; receipts
// render from the agreement's field values." Focused, plain Node test
// (no framework, no browser) for the one piece of this feature that's
// pure logic with no external dependency --
// supabase/functions/_shared/roommate_ledger.mjs's computeSplit()/
// computeBalances()/dueReminderThisMonth()/buildRentReceiptAnswers() --
// same "exercise the real logic, not a reimplementation of it"
// approach as tests/filing/soi_reminder.js and tests/drift/drift_hash.js.
//
// Also checks that every string roommate_ledger.mjs itself composes
// (buildRentReceiptAnswers' remainingBalanceNote) stays neutral per
// Step 18C.4 -- the same advisory/enforcement phrase lists
// lint/copy_lint.py checks index.html/dashboard.js/etc. against,
// applied here to a composed string that file never sees (it's data
// returned from a function call, not literal text in roommate_hub.js/
// roommate.js's own source).
//
// Run directly: node tests/dashboard/roommate_ledger.js
const path = require('path');
const fs = require('fs');

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`);
}

(async () => {
  const moduleUrl = 'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/roommate_ledger.mjs');
  const {
    namesFromAgreementAnswers,
    computeSplit,
    computeBalances,
    currentMonthLabel,
    dueReminderThisMonth,
    buildRentReceiptAnswers,
  } = await import(moduleUrl);

  // --- Seeding two roommates from roommate_agreement's own field shape ---
  const names = namesFromAgreementAnswers({
    roommate1Name: 'Jordan Alex Lee',
    roommate2Name: 'Morgan Lee',
    additionalRoommateNames: '',
  });
  check('two roommates parsed from roommate1Name/roommate2Name', names.length === 2, JSON.stringify(names));
  check('roommate names are exactly Jordan Alex Lee and Morgan Lee, in order', names[0] === 'Jordan Alex Lee' && names[1] === 'Morgan Lee');

  const threeNames = namesFromAgreementAnswers({
    roommate1Name: 'Jordan Alex Lee',
    roommate2Name: 'Morgan Lee',
    additionalRoommateNames: 'Taylor Kim; Sam Rivera',
  });
  check('additionalRoommateNames (semicolon-separated) is parsed in', threeNames.length === 4, JSON.stringify(threeNames));
  check('additionalRoommateNames order is preserved', threeNames[2] === 'Taylor Kim' && threeNames[3] === 'Sam Rivera');

  // --- Splitting an expense: no ratio specified -> even split ---
  const split100among2 = computeSplit(100, names, null);
  check('even split of $100 among 2 roommates sums to exactly $100.00', roundSum(split100among2) === 100, JSON.stringify(split100among2));
  check('even split of $100 among 2 roommates is $50/$50', split100among2['Jordan Alex Lee'] === 50 && split100among2['Morgan Lee'] === 50);

  // Odd-cent case: $100 among 3 -- must still sum exactly, no cent lost
  // or invented, and the leftover cent goes to whichever name has the
  // largest fractional remainder (deterministic, not always the same
  // named roommate).
  const split100among3 = computeSplit(100, threeNames, null);
  check('even split of $100 among 4 roommates sums to exactly $100.00 (no lost/invented cent)', roundSum(split100among3) === 100, JSON.stringify(split100among3));
  const values100among3 = Object.values(split100among3);
  check('every share in an uneven split is within 1 cent of the others', Math.max(...values100among3) - Math.min(...values100among3) <= 0.01);

  // --- A stated ratio, if one is ever given ---
  const ratioSplit = computeSplit(100, names, { 'Jordan Alex Lee': 2, 'Morgan Lee': 1 });
  check('a stated 2:1 ratio splits $100 into $66.67/$33.33', ratioSplit['Jordan Alex Lee'] === 66.67 && ratioSplit['Morgan Lee'] === 33.33, JSON.stringify(ratioSplit));
  check('a stated ratio split still sums to exactly $100.00', roundSum(ratioSplit) === 100);

  // --- Balances: one expense, then a settle-up payment ---
  const entries = [
    { amount: 100, paidBy: 'Jordan Alex Lee', split: split100among2 },
  ];
  let balances = computeBalances(names, entries, []);
  check('after one $100 expense split evenly, payer is +$50 ahead', balances['Jordan Alex Lee'] === 50, JSON.stringify(balances));
  check('after one $100 expense split evenly, the other roommate is -$50 behind', balances['Morgan Lee'] === -50, JSON.stringify(balances));

  const payments = [
    { fromName: 'Morgan Lee', toName: 'Jordan Alex Lee', amount: 50 },
  ];
  balances = computeBalances(names, entries, payments);
  check('marking the $50 settle-up payment brings both roommates to exactly $0', balances['Jordan Alex Lee'] === 0 && balances['Morgan Lee'] === 0, JSON.stringify(balances));

  // A second expense, paid by the other roommate, should move the
  // ledger back the other way -- proves the balance math composes
  // across multiple entries/payments, not just a single-entry case.
  const entries2 = entries.concat([{ amount: 40, paidBy: 'Morgan Lee', split: computeSplit(40, names, null) }]);
  const balances2 = computeBalances(names, entries2, payments);
  check('a second $40 expense paid by the other roommate shifts the balance by exactly $20 each way', balances2['Jordan Alex Lee'] === -20 && balances2['Morgan Lee'] === 20, JSON.stringify(balances2));

  // --- Rent reminder due-date math ---
  check('currentMonthLabel formats a UTC date as YYYY-MM', currentMonthLabel(new Date('2026-11-15T00:00:00Z')) === '2026-11');
  check('reminder is due once the due day of the month has arrived and nothing was sent yet this month', dueReminderThisMonth(new Date('2026-11-15T00:00:00Z'), 1, null) === true);
  check('reminder is NOT due before the due day of the month has arrived', dueReminderThisMonth(new Date('2026-11-01T00:00:00Z'), 15, null) === false);
  check('reminder is NOT due a second time in the same month once already sent', dueReminderThisMonth(new Date('2026-11-20T00:00:00Z'), 1, '2026-11') === false);
  check('reminder IS due again once a new month has started', dueReminderThisMonth(new Date('2026-12-01T00:00:00Z'), 1, '2026-11') === true);

  // --- Rent receipt answers: facts only, neutral copy ---
  const receiptAnswers = buildRentReceiptAnswers({
    payerName: 'Jordan Alex Lee',
    payeeName: 'Morgan Lee',
    propertyAddress: '123 Main St, Apt 4, Springfield',
    amountPaid: 50,
    paymentDateIso: '2026-11-01T00:00:00Z',
    monthLabel: 'November 2026',
    netForPayer: -50,
  });
  check('receipt answers carry the payer/payee/property/amount through unchanged', receiptAnswers.payerName === 'Jordan Alex Lee' && receiptAnswers.payeeName === 'Morgan Lee' && receiptAnswers.propertyAddress === '123 Main St, Apt 4, Springfield' && receiptAnswers.paymentAmount === '50.00');
  check('receipt balance note states the recorded figures, attributed to the ledger', receiptAnswers.remainingBalanceNote === 'Recorded: $50.00 from Jordan Alex Lee; $50.00 remaining for November 2026 per the ledger.', receiptAnswers.remainingBalanceNote);

  const receiptAnswersSettled = buildRentReceiptAnswers({
    payerName: 'Jordan Alex Lee',
    payeeName: 'Morgan Lee',
    propertyAddress: '123 Main St, Apt 4, Springfield',
    amountPaid: 50,
    paymentDateIso: '2026-11-01T00:00:00Z',
    monthLabel: 'November 2026',
    netForPayer: 0,
  });
  check('a settled balance states $0.00 remaining, not a legal conclusion', receiptAnswersSettled.remainingBalanceNote === 'Recorded: $50.00 from Jordan Alex Lee; $0.00 remaining for November 2026 per the ledger.', receiptAnswersSettled.remainingBalanceNote);

  // --- Copy-lint discipline (Step 18C.4): every composed string above,
  // checked against the real, shared phrase lists this project already
  // enforces elsewhere -- not a second, invented list.
  const advisoryPhrases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../lint/advisory_phrases.json'), 'utf8'));
  const enforcementPhrases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../lint/enforcement_phrases.json'), 'utf8'));
  const allPhrases = advisoryPhrases.concat(enforcementPhrases);
  const composedStrings = [
    receiptAnswers.remainingBalanceNote,
    receiptAnswersSettled.remainingBalanceNote,
  ];
  const hits = [];
  composedStrings.forEach(text => {
    const lower = text.toLowerCase();
    allPhrases.forEach(phrase => {
      if (lower.includes(phrase.toLowerCase())) hits.push(`${JSON.stringify(text)} contains banned phrase ${JSON.stringify(phrase)}`);
    });
  });
  check('no advisory/enforcement-claim phrasing in any composed ledger/receipt string', hits.length === 0, hits.join('; '));

  // "you owe"/"is owed" framed as a legal claim is exactly what Step
  // 18C.4's own acceptance example rules out -- checked directly, not
  // just via the shared phrase lists (which don't happen to list these
  // two, since they're the receipt/ledger feature's own risk, not a
  // site-wide one).
  const legalOwingPhrases = ['you owe', 'is owed', 'you must pay', "you're in breach", 'in default'];
  const owingHits = [];
  composedStrings.forEach(text => {
    const lower = text.toLowerCase();
    legalOwingPhrases.forEach(phrase => {
      if (lower.includes(phrase)) owingHits.push(`${JSON.stringify(text)} contains ${JSON.stringify(phrase)}`);
    });
  });
  check('no "you owe" / "is owed" / default framing in any composed ledger/receipt string', owingHits.length === 0, owingHits.join('; '));

  function roundSum(obj) {
    return Math.round(Object.values(obj).reduce((a, b) => a + b, 0) * 100) / 100;
  }

  const failed = checks.filter(c => !c.pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed.`);
  if (failed.length > 0) {
    console.error(`${failed.length} check(s) FAILED.`);
    process.exit(1);
  }
})();
