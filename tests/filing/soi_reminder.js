// MVP_BUILD_PLAN.md Step 16 acceptance: "seeded due dates produce
// exactly the right emails." This is the due-window half of that --
// proves supabase/functions/_shared/soi_reminder.mjs's
// computeSoiReminderDates() actually produces the due date and the
// two reminder dates (60 days before it, 14 days before it) the rule
// requires, for a handful of seeded entity-type/formation-date
// combinations, plus the blank/unparseable edge cases
// resolveNextSteps() (app.js) already has to handle for the parallel
// filing/next_steps.json reminder.
//
// Unlike tests/filing/next_steps.js (which drives a real browser to
// exercise the on-screen/export rendering of a *different* reminder),
// this one needs no browser at all: computeSoiReminderDates() is a
// plain, pure ESM function with zero DOM/Deno dependencies (see the
// module's own header), so this is a plain Node script in the same
// "check() helper, print OK/FAIL, exit 1 on any failure" style this
// repo's other hand-rolled test scripts already use -- just without
// the Playwright setup those need for something that actually touches
// the page.
//
// Run directly: node tests/filing/soi_reminder.js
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
  const moduleUrl = 'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/soi_reminder.mjs');
  const {
    computeSoiReminderDates,
    SOI_INITIAL_FILING_OFFSET_DAYS,
    SOI_REMINDER_OFFSET_DAYS,
    SOI_ENTITY_CITATIONS,
    SOI_FILING_LOCATION_CITATION,
    SOI_LATE_FILING_PENALTY_CITATION,
    buildSoiReminderEmail,
  } = await import(moduleUrl);

  check('initial filing offset is the corpus-verified 90 days (Cal. Corp. Code SS 1502(a)/17702.09(a))', SOI_INITIAL_FILING_OFFSET_DAYS === 90);
  check('reminder offsets are 60 and 14 days before the due date', SOI_REMINDER_OFFSET_DAYS.sixtyDay === 60 && SOI_REMINDER_OFFSET_DAYS.fourteenDay === 14);

  // --- Seeded entity-type/formation-date combinations ---
  const seeds = [
    { label: 'LLC, formed Jan 1, 2026', entityType: 'llc', formationDate: '2026-01-01', wantDue: '2026-04-01', wantR60: '2026-01-31', wantR14: '2026-03-18' },
    { label: 'corporation, formed Jan 1, 2026 (same 90-day initial window as an LLC)', entityType: 'corporation', formationDate: '2026-01-01', wantDue: '2026-04-01', wantR60: '2026-01-31', wantR14: '2026-03-18' },
    { label: 'LLC, formed across a month/year boundary (Dec 15, 2026)', entityType: 'llc', formationDate: '2026-12-15', wantDue: '2027-03-15', wantR60: '2027-01-14', wantR14: '2027-03-01' },
    { label: 'corporation, formed across a leap-day boundary (Jan 10, 2028)', entityType: 'corporation', formationDate: '2028-01-10', wantDue: '2028-04-09', wantR60: '2028-02-09', wantR14: '2028-03-26' },
  ];

  for (const seed of seeds) {
    const { dueDate, reminder60Date, reminder14Date, status } = computeSoiReminderDates(seed.formationDate, seed.entityType);
    check(`${seed.label}: status is "ok"`, status === 'ok', status);
    check(`${seed.label}: due date is exactly 90 days after formation`, dueDate && isoDate(dueDate) === seed.wantDue, dueDate && isoDate(dueDate));
    check(`${seed.label}: 60-day reminder date`, reminder60Date && isoDate(reminder60Date) === seed.wantR60, reminder60Date && isoDate(reminder60Date));
    check(`${seed.label}: 14-day reminder date`, reminder14Date && isoDate(reminder14Date) === seed.wantR14, reminder14Date && isoDate(reminder14Date));
    // The 90-day initial window doesn't differ by entity type (only the
    // *recurring* cadence after it does) -- confirms LLC and corporation
    // seeded on the same formation date land on the identical due date.
  }
  check(
    'LLC and corporation seeded on the identical formation date get the identical initial due date (only the recurring cadence differs by entity type, not the initial 90-day window)',
    isoDate(computeSoiReminderDates('2026-01-01', 'llc').dueDate) === isoDate(computeSoiReminderDates('2026-01-01', 'corporation').dueDate)
  );

  // --- Edge cases: blank and unparseable dates degrade gracefully ---
  const blank = computeSoiReminderDates('', 'llc');
  check('a blank formation date returns status "blank", not a guessed date', blank.status === 'blank' && blank.dueDate === null);
  const invalid = computeSoiReminderDates('sometime next quarter', 'llc');
  check('an unparseable formation date returns status "invalid", not a crash or a guessed date', invalid.status === 'invalid' && invalid.dueDate === null);

  // --- Entity-specific citation lookup used when wording the email ---
  check('an LLC resolves to the LLC-specific statutory citation (Cal. Corp. Code S 17702.09(a))', SOI_ENTITY_CITATIONS.llc.case.includes('17702.09'));
  check('a corporation resolves to the corporation-specific statutory citation (Cal. Corp. Code S 1502(a))', SOI_ENTITY_CITATIONS.corporation.case.includes('1502'));
  check('every entity citation carries the corpus check date it was copied from (2026-09-02)', SOI_ENTITY_CITATIONS.llc.checkedDate === '2026-09-02' && SOI_ENTITY_CITATIONS.corporation.checkedDate === '2026-09-02');
  check('the filing-location fact carries its own checked date and the official bizfileOnline.sos.ca.gov URL', SOI_FILING_LOCATION_CITATION.checkedDate === '2026-09-02' && SOI_FILING_LOCATION_CITATION.filingPortalUrl.includes('bizfileonline.sos.ca.gov'));
  check('the stated "current fee" is the corpus-sourced $250 late-filing penalty, not an invented filing fee', SOI_LATE_FILING_PENALTY_CITATION.amountUsd === 250 && SOI_LATE_FILING_PENALTY_CITATION.checkedDate === '2026-09-02');

  // --- Email copy: facts only, no advisory phrasing ---
  const ADVISORY_WORDS = /\byou (should|must|need to)\b|\bwe recommend\b|\bwe advise\b|\bwe suggest\b|\bmake sure to\b/i;
  const sixtyDayEmail = buildSoiReminderEmail({
    kind: 'sixtyDay',
    entityType: 'llc',
    dueDate: computeSoiReminderDates('2026-01-01', 'llc').dueDate,
    unsubscribeUrl: 'https://example.com/unsubscribe?token=test',
  });
  check('the 60-day email states the computed due date', sixtyDayEmail.text.includes('April 1, 2026'), sixtyDayEmail.text);
  check('the 60-day email states the official filing location', sixtyDayEmail.text.includes('bizfileOnline.sos.ca.gov'));
  check('the 60-day email states the sourced $250 late-filing penalty with its citation', /\$250/.test(sixtyDayEmail.text) && sixtyDayEmail.text.includes('19141'));
  check('the 60-day email carries the unsubscribe link', sixtyDayEmail.text.includes('https://example.com/unsubscribe?token=test'));
  check('the 60-day email contains no advisory phrasing ("inform, never advise")', !ADVISORY_WORDS.test(sixtyDayEmail.text), sixtyDayEmail.text);

  const fourteenDayEmail = buildSoiReminderEmail({
    kind: 'fourteenDay',
    entityType: 'corporation',
    dueDate: computeSoiReminderDates('2026-01-01', 'corporation').dueDate,
    unsubscribeUrl: 'https://example.com/unsubscribe?token=test2',
  });
  check('the 14-day email contains no advisory phrasing either', !ADVISORY_WORDS.test(fourteenDayEmail.text), fourteenDayEmail.text);
  check('the 14-day email says this is the last reminder, the 60-day email says one more is coming', /last reminder/.test(fourteenDayEmail.text) && /one more/i.test(sixtyDayEmail.text));

  const failures = checks.filter(c => !c.pass);
  if (failures.length > 0) {
    console.error(`\n${failures.length} SOI reminder due-window check(s) failed.`);
    process.exit(1);
  }
  console.log('\nSOI reminder due-window tests passed');
})();
