// MVP_BUILD_PLAN.md Step 18B acceptance: "seeded expiry dates produce
// exactly the right reminders." Proves
// supabase/functions/_shared/expiry_radar.mjs's detection
// (detectExpiryDates), the 60/30/7-day reminder-window math
// (computeExpiryReminderDates), and the email copy
// (buildExpiryReminderEmail), for a handful of seeded saved-document
// entries -- plus the one thing Step 18B's own instructions call out
// by name: an SoI deadline is never double-surfaced by this feature.
//
// Same "plain Node script, no framework, check() helper, OK/FAIL,
// exit 1 on any failure" style as tests/filing/soi_reminder.js (read
// its header first) -- computeExpiryReminderDates()/
// detectExpiryDates() are plain, pure ESM functions with zero DOM/Deno
// dependencies (see expiry_radar.mjs's own header), so this needs no
// browser, no Supabase connection, and no seeded database -- the
// "seeded" data here is a handful of in-memory library-entry objects
// shaped exactly like app.js's loadLibrary() returns, fed straight
// into the pure functions under test.
//
// Run directly: node tests/dashboard/expiry_radar.js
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
  const moduleUrl = 'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/expiry_radar.mjs');
  const {
    EXPIRY_LIKE_DATE_FIELDS,
    EXPIRY_REMINDER_OFFSET_DAYS,
    expiryFieldsFor,
    labelForExpiryField,
    computeExpiryReminderDates,
    detectExpiryDates,
    buildExpiryReminderEmail,
  } = await import(moduleUrl);

  check('reminder offsets are 60, 30, and 7 days before the target date', EXPIRY_REMINDER_OFFSET_DAYS.sixtyDay === 60 && EXPIRY_REMINDER_OFFSET_DAYS.thirtyDay === 30 && EXPIRY_REMINDER_OFFSET_DAYS.sevenDay === 7);

  // --- Seeded target-date combinations: the day-math itself ---
  const seeds = [
    { label: 'a sublease ending Apr 1, 2026', targetDate: '2026-04-01', wantR60: '2026-01-31', wantR30: '2026-03-02', wantR7: '2026-03-25' },
    { label: 'a lease ending across a month/year boundary (2027-01-15)', targetDate: '2027-01-15', wantR60: '2026-11-16', wantR30: '2026-12-16', wantR7: '2027-01-08' },
    { label: 'a loan maturity date across a leap-day boundary (2028-03-10)', targetDate: '2028-03-10', wantR60: '2028-01-10', wantR30: '2028-02-09', wantR7: '2028-03-03' },
  ];
  for (const seed of seeds) {
    const { targetDate, reminder60Date, reminder30Date, reminder7Date, status } = computeExpiryReminderDates(seed.targetDate);
    check(`${seed.label}: status is "ok"`, status === 'ok', status);
    check(`${seed.label}: target date is used as-is, not shifted`, targetDate && isoDate(targetDate) === seed.targetDate, targetDate && isoDate(targetDate));
    check(`${seed.label}: 60-day reminder date`, reminder60Date && isoDate(reminder60Date) === seed.wantR60, reminder60Date && isoDate(reminder60Date));
    check(`${seed.label}: 30-day reminder date`, reminder30Date && isoDate(reminder30Date) === seed.wantR30, reminder30Date && isoDate(reminder30Date));
    check(`${seed.label}: 7-day reminder date`, reminder7Date && isoDate(reminder7Date) === seed.wantR7, reminder7Date && isoDate(reminder7Date));
  }

  // --- Edge cases: blank and unparseable dates degrade gracefully ---
  const blank = computeExpiryReminderDates('');
  check('a blank target date returns status "blank", not a guessed date', blank.status === 'blank' && blank.targetDate === null);
  const invalid = computeExpiryReminderDates('whenever the lease ends');
  check('an unparseable target date returns status "invalid", not a crash or a guessed date', invalid.status === 'invalid' && invalid.targetDate === null);

  // --- detectExpiryDates(): seeded saved-document entries, the shape loadLibrary() returns ---
  const seededEntries = [
    { id: 'sublease-1', documentId: 'sublease_agreement', title: 'Sublease with Jordan Lee', answers: { subleaseEndDate: '2026-06-30', subleaseStartDate: '2026-01-01', dateSigned: '2025-12-15' } },
    { id: 'lease-1', documentId: 'residential_lease', title: 'Apartment lease', answers: { leaseEndDate: '2026-08-31', leaseStartDate: '2025-09-01' } },
    { id: 'note-1', documentId: 'deed_of_trust_promissory_note', title: 'Seller-financed note', answers: { maturityDate: '2030-01-01', firstPaymentDueDate: '2026-02-01', dateSigned: '2026-01-01' } },
    { id: 'hipaa-1', documentId: 'hipaa_authorization', title: 'HIPAA authorization', answers: { expirationDate: '2027-01-01' } },
    // A document with no expiry-like field at all (an NDA has no date
    // field in EXPIRY_LIKE_DATE_FIELDS) -- must contribute nothing.
    { id: 'nda-1', documentId: 'nda', title: 'Mutual NDA', answers: { companyName: 'Acme', effectiveDate: '2026-01-01' } },
    // A matching document with the field left blank -- must contribute
    // nothing either (nothing to remind about).
    { id: 'lease-2', documentId: 'residential_lease', title: 'Second apartment lease', answers: { leaseEndDate: '' } },
    // The exact two formation documents the SoI reminder (Step 16,
    // soi_reminder_optins) already tracks via articlesFiledDate --
    // must contribute nothing, so this feature never double-surfaces
    // that same law-based deadline.
    { id: 'llc-1', documentId: 'llc_articles_of_organization', title: 'Acme Holdings LLC articles', answers: { articlesFiledDate: '2026-01-01' } },
    { id: 'inc-1', documentId: 'articles_of_incorporation', title: 'Acme Inc. articles', answers: { articlesFiledDate: '2026-01-01' } },
    { id: 'soi-1', documentId: 'statement_of_information', title: 'Statement of Information', answers: { statementFiledDate: '2026-01-01' } },
  ];

  const detected = detectExpiryDates(seededEntries);
  check('exactly 4 expiry-like dates detected from 9 seeded entries', detected.length === 4, `got ${detected.length}`);

  const byEntryId = Object.fromEntries(detected.map(d => [d.entryId, d]));
  check('sublease end date detected with the right field/label/date', byEntryId['sublease-1'] && byEntryId['sublease-1'].fieldId === 'subleaseEndDate' && byEntryId['sublease-1'].label === 'Sublease end date' && isoDate(byEntryId['sublease-1'].targetDate) === '2026-06-30');
  check('residential lease end date detected', byEntryId['lease-1'] && byEntryId['lease-1'].fieldId === 'leaseEndDate' && isoDate(byEntryId['lease-1'].targetDate) === '2026-08-31');
  check('promissory note maturity date detected, not its first-payment-due date', byEntryId['note-1'] && byEntryId['note-1'].fieldId === 'maturityDate' && isoDate(byEntryId['note-1'].targetDate) === '2030-01-01');
  check('HIPAA authorization expiration date detected', byEntryId['hipaa-1'] && byEntryId['hipaa-1'].fieldId === 'expirationDate' && isoDate(byEntryId['hipaa-1'].targetDate) === '2027-01-01');

  check('an unrelated document (NDA) contributes nothing', !byEntryId['nda-1']);
  check('a matching document with the field left blank contributes nothing', !byEntryId['lease-2']);

  // --- The never-double-surface-SoI check Step 18B's own instructions call out by name ---
  check(
    'neither formation document\'s articlesFiledDate is ever detected (that date feeds the separate, already-surfaced SoI deadline, never this list)',
    !byEntryId['llc-1'] && !byEntryId['inc-1']
  );
  check(
    'statement_of_information\'s statementFiledDate is never detected either',
    !byEntryId['soi-1']
  );
  check(
    'EXPIRY_LIKE_DATE_FIELDS itself excludes every SoI-related document/field, not just by accident of the seeded data',
    expiryFieldsFor('llc_articles_of_organization').length === 0
      && expiryFieldsFor('articles_of_incorporation').length === 0
      && expiryFieldsFor('statement_of_information').length === 0
  );

  // --- labelForExpiryField() ---
  check('labelForExpiryField resolves the registered label', labelForExpiryField('sublease_agreement', 'subleaseEndDate') === 'Sublease end date');
  check('labelForExpiryField falls back to a neutral label for an unknown pair, rather than crashing', labelForExpiryField('nda', 'effectiveDate') === 'Date');

  // --- Email copy: facts only, no advisory phrasing ---
  const ADVISORY_WORDS = /\byou (should|must|need to)\b|\bwe recommend\b|\bwe advise\b|\bwe suggest\b|\bmake sure to\b/i;
  const sixtyDayEmail = buildExpiryReminderEmail({
    kind: 'sixtyDay',
    title: 'Sublease with Jordan Lee',
    label: 'Sublease end date',
    targetDate: computeExpiryReminderDates('2026-06-30').targetDate,
    unsubscribeUrl: 'https://example.com/unsubscribe?token=test',
  });
  check('the 60-day email states the document title and the date', sixtyDayEmail.text.includes('Sublease with Jordan Lee') && sixtyDayEmail.text.includes('June 30, 2026'));
  check('the 60-day email labels the date user-supplied / not independently verified', /you entered/i.test(sixtyDayEmail.text) && /not independently verified/i.test(sixtyDayEmail.text));
  check('the 60-day email carries the unsubscribe link', sixtyDayEmail.text.includes('https://example.com/unsubscribe?token=test'));
  check('the 60-day email contains no advisory phrasing ("inform, never advise")', !ADVISORY_WORDS.test(sixtyDayEmail.text), sixtyDayEmail.text);
  check('the 60-day email says two more reminders are coming', /two more reminders/i.test(sixtyDayEmail.text));

  const sevenDayEmail = buildExpiryReminderEmail({
    kind: 'sevenDay',
    title: 'Sublease with Jordan Lee',
    label: 'Sublease end date',
    targetDate: computeExpiryReminderDates('2026-06-30').targetDate,
    unsubscribeUrl: 'https://example.com/unsubscribe?token=test2',
  });
  check('the 7-day email contains no advisory phrasing either', !ADVISORY_WORDS.test(sevenDayEmail.text), sevenDayEmail.text);
  check('the 7-day email says this is the last reminder', /last reminder/i.test(sevenDayEmail.text));

  const failures = checks.filter(c => !c.pass);
  if (failures.length > 0) {
    console.error(`\n${failures.length} expiry radar check(s) failed.`);
    process.exit(1);
  }
  console.log('\nexpiry radar tests passed');
})();
