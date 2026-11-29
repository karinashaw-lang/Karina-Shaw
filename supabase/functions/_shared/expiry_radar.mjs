// MVP_BUILD_PLAN.md Step 18B: "Expiry radar." The OTHER kind of
// time-sensitive date Step 18B asks for, distinct from the law-based
// Statement of Information due-window reminder (soi_reminder.mjs,
// already its own opt-in table and already surfaced on the dashboard)
// -- a date the user themselves typed into a saved document's own
// field, used as-is and labeled user-supplied, never independently
// verified (Step 18B.4). Plain ESM, zero DOM/Node/Deno-specific APIs
// -- same "importable unmodified by a browser, by Deno.serve, and by
// a plain Node test" discipline document_engine.mjs/soi_reminder.mjs
// already document and tests/dashboard/expiry_radar.js proves for
// this file specifically. dashboard.js keeps its own, much smaller
// inline copy of just the registry + a preview parse (same
// "account.js keeps its own small inline copy of the SoI preview
// math" convention soi_reminder.mjs's own header describes); this
// file is the one place the actual send-time computation, the
// registry of which fields qualify, and the email copy can drift.
//
// EXPIRY_LIKE_DATE_FIELDS IS A DELIBERATELY SHORT, HAND-REVIEWED LIST,
// NOT EVERY "type": "date" FIELD IN THE LAUNCH SET. Scanning
// data/documents.json's launch-set documents
// (supabase/functions/release-document/data/launch_set_documents.json,
// the 128-document corpus subset this project's own build step
// already restricts a shipped feature to -- see
// tools/build_release_bundle.py) for every `"type": "date"` field
// turns up roughly 90 of them, and most are NOT expiry-like:
//   - "Date signed" (dateSigned) on dozens of documents -- a signing
//     date, not a forward-looking deadline. Never surfaced.
//   - Historical facts a document records, not a date to act on:
//     dateOfDeath, childDOB, incidentDate, marriageDate (the ones
//     recording when a marriage already happened), separationDate,
//     closingDate once closed, moveInDate/moveOutDate on a completed
//     security-deposit itemization, filingDate once filed,
//     statementFiledDate on statement_of_information (already filed,
//     by definition, once that field has a value).
//   - A document's own near-term, self-contained notice/response
//     deadline (trade_secret_cease_and_desist's demandDate, the
//     COBRA/Cal-COBRA election notices' electionDeadline, every
//     "notice to quit/vacate/perform" document's noticeDate, WARN's
//     terminationDate): each of these is the whole point of a
//     one-shot notice the person is generating right now, already
//     states its own deadline in the document body, and typically has
//     days, not months, left on it by the time it's saved -- not the
//     "set it once, get reminded months later" shape Step 18B's own
//     lease/rental-renewal framing describes. Left out deliberately,
//     not missed.
//   - articlesFiledDate (llc_articles_of_organization,
//     articles_of_incorporation): the INPUT to the law-based SoI
//     due-window rule, not an expiry date of its own -- including it
//     here would double-surface the exact same SoI deadline
//     dashboard.js's renderUpcomingDeadlines() already shows, sourced
//     from soi_reminder_optins. Deliberately excluded so the two
//     sections can never collide; see tests/dashboard/expiry_radar.js
//     for the check that proves it.
//   - founders_agreement's vestingStartDate, premarital_agreement's
//     (anticipated) marriageDate: a START/trigger date for something
//     else, not an end/renewal/due date.
//
// What's left, and genuinely matches Step 18B.1's own examples
// ("lease/rental end dates, agreement renewal dates") or their direct
// analog, is this short list:
//   - residential_lease.leaseEndDate / commercial_lease.leaseEndDate /
//     sublease_agreement.subleaseEndDate -- an ongoing tenancy's own
//     end date, the canonical case the build plan names.
//   - deed_of_trust_promissory_note.maturityDate -- a loan's final due
//     date, the launch-set analog of the build plan's other named
//     example (`promissory_note_between_individuals`'s `dueDate`,
//     which is NOT in this corpus's approved launch set today --
//     LAUNCH_SET_PROPOSAL.md / launch_set_documents.json list 128
//     documents and that one isn't among them -- so it's correctly
//     left out of a feature scoped to launch-set documents; add it
//     here the same way, by document_id/field_id, if that document is
//     ever added to the approved launch set).
//   - hipaa_authorization.expirationDate -- a literal "Expiration
//     date or event" field.
//
// Each entry carries an `officialLink` slot for the rare case a
// user-supplied date DOES have a genuine official link (there isn't
// one for any of these five today -- a lease end date or a private
// loan's maturity date has no government page to check against,
// unlike the SoI case's sos.ca.gov link) -- kept null rather than
// omitted, so a future entry that does have one doesn't need the
// shape of every reader of this list to change.
export const EXPIRY_LIKE_DATE_FIELDS = Object.freeze([
  Object.freeze({ documentId: 'residential_lease', fieldId: 'leaseEndDate', label: 'Lease end date', officialLink: null }),
  Object.freeze({ documentId: 'commercial_lease', fieldId: 'leaseEndDate', label: 'Lease end date', officialLink: null }),
  Object.freeze({ documentId: 'sublease_agreement', fieldId: 'subleaseEndDate', label: 'Sublease end date', officialLink: null }),
  Object.freeze({ documentId: 'deed_of_trust_promissory_note', fieldId: 'maturityDate', label: 'Loan maturity date', officialLink: null }),
  Object.freeze({ documentId: 'hipaa_authorization', fieldId: 'expirationDate', label: 'Authorization expiration date', officialLink: null }),
]);

export function expiryFieldsFor(documentId) {
  return EXPIRY_LIKE_DATE_FIELDS.filter(f => f.documentId === documentId);
}

export function labelForExpiryField(documentId, fieldId) {
  const match = EXPIRY_LIKE_DATE_FIELDS.find(f => f.documentId === documentId && f.fieldId === fieldId);
  return match ? match.label : 'Date';
}

export const EXPIRY_REMINDER_OFFSET_DAYS = { sixtyDay: 60, thirtyDay: 30, sevenDay: 7 };

export function addDays(date, days) {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

// Pure: given a raw date string (as it sits in the saved document's
// own answers, or as copied into expiry_radar_optins.target_date at
// opt-in time), returns the target date plus the three reminder dates
// (60/30/7 days before it) -- or, for a blank or unparseable date,
// nulls plus a status flag, same convention computeSoiReminderDates()
// already uses, so a caller can show a neutral fact rather than
// guessing or crashing. Unlike soi_reminder.mjs, there is no offset
// math between the raw date and the "due" date -- the field value
// itself IS the date being tracked, which is exactly what "used as-is"
// means.
export function computeExpiryReminderDates(targetDateStr) {
  const raw = (targetDateStr || '').trim();
  if (!raw) {
    return { targetDate: null, reminder60Date: null, reminder30Date: null, reminder7Date: null, status: 'blank' };
  }
  const parsed = new Date(raw);
  if (isNaN(parsed.getTime())) {
    return { targetDate: null, reminder60Date: null, reminder30Date: null, reminder7Date: null, status: 'invalid' };
  }
  const targetDate = parsed;
  const reminder60Date = addDays(targetDate, -EXPIRY_REMINDER_OFFSET_DAYS.sixtyDay);
  const reminder30Date = addDays(targetDate, -EXPIRY_REMINDER_OFFSET_DAYS.thirtyDay);
  const reminder7Date = addDays(targetDate, -EXPIRY_REMINDER_OFFSET_DAYS.sevenDay);
  return { targetDate, reminder60Date, reminder30Date, reminder7Date, status: 'ok' };
}

// Pure: given the user's saved-document entries (the exact shape
// loadLibrary() -- app.js -- returns: {id, documentId, title,
// answers}[]), returns every expiry-like date actually present in
// them. The one place both dashboard.js's "Upcoming dates from your
// documents" section and this file's own test exercise the same
// detection logic -- dashboard.js keeps an inlined mirror of this
// (same "small inline copy" convention as account.js's
// previewSoiInitialDueDate), since it has no bundler to import this
// ESM module through a plain <script> tag, but the matching logic and
// the exclusions above are proven once, here.
export function detectExpiryDates(entries) {
  const out = [];
  (entries || []).forEach(entry => {
    expiryFieldsFor(entry.documentId).forEach(fieldDef => {
      const raw = entry.answers && entry.answers[fieldDef.fieldId];
      if (!raw) return;
      const { targetDate, status } = computeExpiryReminderDates(raw);
      if (status !== 'ok') return;
      out.push({
        entryId: entry.id,
        documentId: entry.documentId,
        title: entry.title,
        fieldId: fieldDef.fieldId,
        label: fieldDef.label,
        officialLink: fieldDef.officialLink,
        targetDateStr: raw,
        targetDate,
      });
    });
  });
  return out;
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// Facts-only email copy (MVP_BUILD_PLAN.md's "inform, never advise"):
// states which date, on which saved document, is approaching, and
// says plainly it's user-supplied and not independently verified --
// never what the reader should do about it. No citation/official-link
// paragraph at all (unlike buildSoiReminderEmail) because none of
// EXPIRY_LIKE_DATE_FIELDS' entries carry one today -- see
// EXPIRY_LIKE_DATE_FIELDS' own comment on officialLink.
export function buildExpiryReminderEmail({ kind, title, label, targetDate, unsubscribeUrl }) {
  const targetDateText = targetDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const daysOut = kind === 'sixtyDay' ? 60 : kind === 'thirtyDay' ? 30 : 7;
  const otherReminderNote = kind === 'sixtyDay'
    ? 'Two more reminders like this are scheduled -- 30 days and 7 days before that date.'
    : kind === 'thirtyDay'
      ? 'One more reminder like this is scheduled for 7 days before that date.'
      : 'This is the last reminder scheduled for this date.';

  const subject = `${label} for "${title}": ${targetDateText}`;
  const text = `Hi,

This is a factual reminder about a date on a document you saved, not legal advice.

${label} for "${title}": ${targetDateText} (${daysOut} days from today).

This date is the one you entered when you filled out this document. It is used as you entered it -- Groundtruth has not independently verified it, and this email makes no claim about what it means or what, if anything, to do about it.

${otherReminderNote}

Unsubscribe from these reminders: ${unsubscribeUrl}

-- Groundtruth`;

  return { subject, text };
}

export { isoDate };
