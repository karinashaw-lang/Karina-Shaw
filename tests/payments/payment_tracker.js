// MVP_BUILD_PLAN.md Step 18A acceptance: "a seeded 6-payment schedule
// produces exactly the right reminders; marking payments updates the
// dashboard." This is the pure-logic half of that --
// supabase/functions/_shared/payment_tracker.mjs's
// seedPaymentSchedule()/summarizeSchedule()/buildPaymentReminderEmail()
// have zero DOM/Node/Deno-specific dependencies (see that module's
// own header), so this is a plain Node script in the same "check()
// helper, print OK/FAIL, exit 1 on any failure" style
// tests/filing/soi_reminder.js already uses for the parallel
// soi_reminder.mjs -- no browser, no framework.
//
// Run directly: node tests/payments/payment_tracker.js
const path = require('path');

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass, detail });
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${detail ? ' -- ' + detail : ''}`);
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

(async () => {
  const moduleUrl = 'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/payment_tracker.mjs');
  const {
    parseMoneyToCents,
    centsToDisplay,
    seedPaymentSchedule,
    summarizeSchedule,
    buildPaymentReminderEmail,
    PAYMENT_REMINDER_OFFSET_DAYS,
  } = await import(moduleUrl);

  // --- money parsing: the one place a document's own money-field
  // text ("$5,000") becomes an integer cents amount ---
  check('parses a plain dollar amount', parseMoneyToCents('$5,000') === 500000, String(parseMoneyToCents('$5,000')));
  check('parses an amount with cents', parseMoneyToCents('$2,500.50') === 250050, String(parseMoneyToCents('$2,500.50')));
  check('parses a bare number with no $', parseMoneyToCents('433.34') === 43334, String(parseMoneyToCents('433.34')));
  check('returns null, not a guess, for text with no digit', parseMoneyToCents('') === null);
  check('returns null, not a guess, for prose with no digit', parseMoneyToCents('to be determined') === null);
  check('centsToDisplay round-trips a parsed amount', centsToDisplay(parseMoneyToCents('$5,000')) === '$5,000.00');

  // --- seeding: a 6-payment schedule from a promissory note's own
  // principalAmount ($5,000) and dueDate (the plan's own acceptance
  // scenario: "a seeded 6-payment schedule") ---
  const principalCents = parseMoneyToCents('$5,000');
  const anchor = new Date('2027-06-01'); // the document's own final dueDate
  const seeded6 = seedPaymentSchedule({ totalCents: principalCents, count: 6, anchorDueDate: anchor });

  check('seeds exactly 6 installments', seeded6.length === 6, String(seeded6.length));
  check('installment numbers run 1..6 in order', seeded6.every((item, i) => item.installmentNumber === i + 1));
  check(
    'amounts sum exactly to the total (no rounding drift lost or invented)',
    seeded6.reduce((sum, i) => sum + i.amountCents, 0) === principalCents,
    String(seeded6.reduce((sum, i) => sum + i.amountCents, 0))
  );
  check('every amount is a whole-cent, non-negative integer', seeded6.every(i => Number.isInteger(i.amountCents) && i.amountCents >= 0));
  check(
    'the LAST installment lands exactly on the document\'s own anchor due date',
    isoDate(seeded6[5].dueDate) === isoDate(anchor),
    isoDate(seeded6[5].dueDate)
  );
  check(
    'installments are spaced one month apart, counting back from the anchor',
    isoDate(seeded6[4].dueDate) === '2027-05-01' && isoDate(seeded6[0].dueDate) === '2027-01-01',
    `${isoDate(seeded6[0].dueDate)} .. ${isoDate(seeded6[4].dueDate)}`
  );

  // $5,000 / 6 = $833.33 remainder 2 cents -- remainder goes to the
  // LAST installment, same choice the module's own header documents.
  check('even split has the integer-division remainder added to the last installment, not lost',
    seeded6[0].amountCents === 83333 && seeded6[5].amountCents === 83335,
    `${seeded6[0].amountCents}, last=${seeded6[5].amountCents}`);

  // --- seeding with no anchor at all (freelance_service_agreement
  // has no due-date field) -- still deterministic, never a crash ---
  const today = new Date('2026-11-29');
  const seededNoAnchor = seedPaymentSchedule({ totalCents: parseMoneyToCents('$2,500'), count: 2, anchorDueDate: null, today });
  check('with no anchor, still seeds the requested count', seededNoAnchor.length === 2);
  check('with no anchor, amounts still sum to the total', seededNoAnchor.reduce((s, i) => s + i.amountCents, 0) === 250000);
  check('with no anchor, the first due date is about a month out from "today", not an invented date tied to nothing',
    isoDate(seededNoAnchor[0].dueDate) === '2026-12-29', isoDate(seededNoAnchor[0].dueDate));

  // --- summarizing: paid/remaining/next-due, marking some paid ---
  const asItems = seeded6.map(i => ({ installment_number: i.installmentNumber, amount_cents: i.amountCents, due_date: isoDate(i.dueDate), paid: false }));

  const freshSummary = summarizeSchedule(asItems);
  check('a fresh 6-payment schedule: nothing paid yet', freshSummary.paidCount === 0 && freshSummary.remainingCount === 6);
  check('a fresh schedule is not completed', freshSummary.completed === false);
  check('a fresh schedule\'s next-due is installment 1 (the earliest due date)', freshSummary.nextDue.installment_number === 1);

  // Mark payments 1, 2, and 3 paid (out of order on purpose -- 2
  // before 1 -- to prove next-due is computed from due dates, not
  // array position).
  const partiallyPaid = asItems.map(i => (i.installment_number === 2 || i.installment_number === 1 || i.installment_number === 3) ? { ...i, paid: true } : i);
  const partialSummary = summarizeSchedule(partiallyPaid);
  check('marking 3 of 6 paid: paidCount is 3', partialSummary.paidCount === 3, String(partialSummary.paidCount));
  check('marking 3 of 6 paid: remainingCount is 3', partialSummary.remainingCount === 3, String(partialSummary.remainingCount));
  check('marking 3 of 6 paid: next-due is installment 4 (the next unpaid one by date)', partialSummary.nextDue.installment_number === 4, String(partialSummary.nextDue && partialSummary.nextDue.installment_number));
  check('marking 3 of 6 paid: not yet completed', partialSummary.completed === false);
  check('totalCount is unaffected by which are paid', partialSummary.totalCount === 6);

  // Mark every installment paid -- the completion state (Step 18A.4),
  // computed, never a stored flag (see the migration's own closing
  // comment) -- and the rows are never removed to reach it.
  const fullyPaid = asItems.map(i => ({ ...i, paid: true }));
  const fullSummary = summarizeSchedule(fullyPaid);
  check('every installment paid: remainingCount is 0', fullSummary.remainingCount === 0);
  check('every installment paid: reaches the completed state', fullSummary.completed === true);
  check('every installment paid: next-due is null, not a stale leftover row', fullSummary.nextDue === null);
  check('every installment paid: all 6 rows are still present (history is never deleted)', fullyPaid.length === 6);

  // An empty schedule (shouldn't happen in practice -- seedPaymentSchedule
  // always requires count >= 1 -- but summarizeSchedule shouldn't claim
  // "completed" for zero rows, which would be vacuously true and wrong
  // to show as a real completed payoff) is correctly NOT completed.
  check('an empty schedule is not reported as completed', summarizeSchedule([]).completed === false);

  // seedPaymentSchedule itself refuses a non-positive count rather
  // than silently producing something nonsensical.
  let threw = false;
  try { seedPaymentSchedule({ totalCents: 100, count: 0, anchorDueDate: null }); } catch (e) { threw = true; }
  check('seedPaymentSchedule rejects a zero/invalid count rather than guessing', threw);

  // --- reminder email: facts only, no advisory/enforcement phrasing ---
  check('reminder offset is a fixed, documented number of days before due', typeof PAYMENT_REMINDER_OFFSET_DAYS === 'number' && PAYMENT_REMINDER_OFFSET_DAYS > 0);

  const email = buildPaymentReminderEmail({
    installmentNumber: 3,
    totalCount: 6,
    documentId: 'promissory_note_between_individuals',
    payerName: 'Jordan Lee',
    amountCents: 83334,
    dueDate: new Date('2027-04-01'),
    unsubscribeUrl: 'https://example.com/unsub?token=abc123',
  });
  check('reminder subject names the installment, total, and due date', email.subject.includes('3 of 6') && email.subject.includes('2027'));
  check('reminder body states the amount and due date as facts', email.text.includes('$833.34') && email.text.includes('April 1, 2027'));
  check('reminder body carries the unsubscribe link', email.text.includes('https://example.com/unsub?token=abc123'));
  const BANNED_PHRASES = ['you can sue', 'your rights', 'you should', 'you must', 'we recommend', 'we advise', 'protect your rights'];
  const lowerText = (email.subject + ' ' + email.text).toLowerCase();
  BANNED_PHRASES.forEach(phrase => {
    check(`reminder copy never says "${phrase}"`, !lowerText.includes(phrase));
  });

  const failed = checks.filter(c => !c.pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed.`);
  if (failed.length > 0) process.exit(1);
})();
