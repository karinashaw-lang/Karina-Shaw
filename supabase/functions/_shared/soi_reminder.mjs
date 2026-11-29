// MVP_BUILD_PLAN.md Step 16: the due-window computation for the
// opt-in Statement of Information reminder, plus the exact facts
// (citations, filing location, late-filing penalty) the
// send-soi-reminders edge function emails. Plain ESM, zero DOM/Node/
// Deno-specific APIs -- same "importable unmodified by a browser, by
// Deno.serve, and by a plain Node test" discipline
// supabase/functions/_shared/document_engine.mjs already documents
// and tests/release_document/test_document_engine_parity.js already
// proves for that file. account.js keeps its own, much smaller inline
// copy of just the "preview the due date while typing" math (same
// "app.js keeps its own copy, unchanged" convention
// document_engine.mjs's header describes for the client side); this
// file is the one place the actual send-time computation and the
// facts an email states can drift, and tests/filing/soi_reminder.js
// is what proves the computation itself, not just a comment claiming
// it.
//
// THE RULE ITSELF IS NOT RE-DERIVED HERE. Every date and every fact
// below is copied, not guessed, from this corpus's own already-
// verified research:
//   - The 90-day initial filing window (same for both entity types --
//     what differs between entity types is the *recurring* cadence
//     after that first filing, not reachable from a formation date
//     alone, so this feature only ever reminds about the one initial
//     filing): data/clauses.json's `soi_filing_deadlines` clause,
//     checkedDate 2026-09-02, Cal. Corp. Code SS 1502(a)/(d)
//     (corporations) and SS 17702.09(a)/(c) (LLCs) -- already surfaced
//     as a computed reminder in filing/next_steps.json's
//     `llc_soi_initial_filing`/`articlesinc_soi_initial_filing` steps
//     (offsetDays: 90 in both).
//   - Where it's filed: data/clauses.json's
//     `agentservice_change_after_formation` clause, checkedDate
//     2026-09-02, quoting the Secretary of State's own published FAQ
//     guidance that a Statement of Information is filed online at
//     bizfileOnline.sos.ca.gov.
//   - The $250 figure stated as "current fee" in the reminder emails:
//     this corpus has no verified Secretary-of-State *filing* fee
//     amount for the Statement of Information itself (Step 15's
//     filing-instruction-sheet work, which would normally carry that,
//     hasn't reached this document yet -- see filing/README.md) --
//     inventing one would violate this project's "no fee without a
//     corpus source and a check date" rule (MVP_BUILD_PLAN.md Step
//     15.3). What the corpus DOES already have, verified, is the
//     statutory penalty for NOT filing: data/clauses.json's
//     `soi_penalty_for_nonfiling` clause, checkedDate 2026-09-02, Cal.
//     Rev. & Tax. Code S 19141, a $250 penalty assessed once the
//     Secretary of State certifies a delinquent entity to the
//     Franchise Tax Board. The email states this honestly as the
//     penalty for a late filing, not as a filing fee.

export const SOI_INITIAL_FILING_OFFSET_DAYS = 90;
export const SOI_REMINDER_OFFSET_DAYS = { sixtyDay: 60, fourteenDay: 14 };

// One citation per entity type, copied verbatim (case/cite/url/quote)
// from data/clauses.json's `soi_filing_deadlines` clause -- the same
// two statutory subsections filing/next_steps.json's
// `llc_soi_initial_filing`/`articlesinc_soi_initial_filing` steps
// already cite for this exact 90-day rule.
export const SOI_ENTITY_CITATIONS = Object.freeze({
  llc: Object.freeze({
    case: 'Cal. Corp. Code § 17702.09(a)',
    cite: 'California Revised Uniform Limited Liability Company Act, initial and biennial statement of information',
    url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CORP&sectionNum=17702.09.',
    quote: 'Every limited liability company and every foreign limited liability company registered to transact intrastate business in this state shall deliver to the Secretary of State for filing within 90 days after the filing of its original articles of organization or registering to transact intrastate business and biennially thereafter during the applicable filing period, on a form prescribed by the Secretary of State, a statement of information containing:',
    checkedDate: '2026-09-02',
  }),
  corporation: Object.freeze({
    case: 'Cal. Corp. Code § 1502(a)',
    cite: 'California General Corporation Law, initial and annual statement of information',
    url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CORP&sectionNum=1502.',
    quote: 'Every corporation shall file, within 90 days after the filing of its original articles and annually thereafter during the applicable filing period, on a form prescribed by the Secretary of State, a statement containing all of the following:',
    checkedDate: '2026-09-02',
  }),
});

// Copied verbatim from data/clauses.json's
// `agentservice_change_after_formation` clause.
export const SOI_FILING_LOCATION_CITATION = Object.freeze({
  case: "Cal. Sec'y of State, Business Entities FAQ — Agent for Service of Process",
  cite: "California Secretary of State, published guidance on changing an entity's agent for service of process",
  url: 'https://www.sos.ca.gov/business-programs/business-entities/faqs',
  quote: 'A business registered with the California Secretary of State may change its address(es) by submitting the appropriate document: California Stock Corporation and Out-of-State Corporation: File online at bizfileOnline.sos.ca.gov the Statement of Information – CA and Out-of-State Corporation.',
  checkedDate: '2026-09-02',
  filingPortalUrl: 'https://bizfileonline.sos.ca.gov/',
});

// Copied verbatim from data/clauses.json's `soi_penalty_for_nonfiling`
// clause. See the file header for why this -- not an invented filing
// fee -- is what the email states as the current, sourced dollar
// figure.
export const SOI_LATE_FILING_PENALTY_CITATION = Object.freeze({
  case: 'Cal. Rev. & Tax. Code § 19141',
  cite: 'Penalties and Additions to Tax, the $250 penalty for corporations and LLCs',
  url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=RTC&sectionNum=19141.',
  quote: 'Upon certification by the Secretary of State pursuant to subdivision (a) of Section 2204 or subdivision (a) of Section 17713.09 of the Corporations Code, the Franchise Tax Board shall assess a penalty of two hundred fifty dollars ($250).',
  checkedDate: '2026-09-02',
  amountUsd: 250,
});

export function addDays(date, days) {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + days);
  return d;
}

// Pure: given a raw formation-date string (as typed into the opt-in
// prompt) and an entity type, returns the computed initial filing due
// date and the two reminder dates (60 days and 14 days before it) --
// or, for a blank or unparseable date, nulls plus a flag describing
// which, so a caller can show a neutral fact rather than guessing or
// crashing (same convention app.js's resolveNextSteps() already uses
// for the parallel filing/next_steps.json reminder).
export function computeSoiReminderDates(formationDateStr, entityType) {
  const raw = (formationDateStr || '').trim();
  if (!raw) {
    return { dueDate: null, reminder60Date: null, reminder14Date: null, status: 'blank' };
  }
  const parsed = new Date(raw);
  if (isNaN(parsed.getTime())) {
    return { dueDate: null, reminder60Date: null, reminder14Date: null, status: 'invalid' };
  }
  const dueDate = addDays(parsed, SOI_INITIAL_FILING_OFFSET_DAYS);
  const reminder60Date = addDays(dueDate, -SOI_REMINDER_OFFSET_DAYS.sixtyDay);
  const reminder14Date = addDays(dueDate, -SOI_REMINDER_OFFSET_DAYS.fourteenDay);
  return { dueDate, reminder60Date, reminder14Date, status: 'ok' };
}

export function soiCitationFor(entityType) {
  return SOI_ENTITY_CITATIONS[entityType] || SOI_ENTITY_CITATIONS.llc;
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// Facts-only email copy (MVP_BUILD_PLAN.md's "inform, never advise" --
// states what the SoI is, where it's filed, and the current sourced
// penalty figure, with the due date and a reminder this is the only
// other email of its kind before the next one; never tells the reader
// what they should do or whether/when to act).
export function buildSoiReminderEmail({ kind, entityType, dueDate, unsubscribeUrl }) {
  const entityLabel = entityType === 'corporation' ? 'corporation' : 'LLC';
  const citation = soiCitationFor(entityType);
  const dueDateText = dueDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const daysOut = kind === 'sixtyDay' ? 60 : 14;
  const otherReminderNote = kind === 'sixtyDay'
    ? 'One more reminder like this is scheduled for 14 days before that date.'
    : 'This is the second and last reminder scheduled for this filing.';

  const subject = `Statement of Information due ${dueDateText}`;
  const text = `Hi,

This is a factual reminder about a California filing, not legal advice.

A California ${entityLabel} is required to file an initial Statement of Information with the Secretary of State within 90 days of its formation articles being filed. Based on the formation date entered for this reminder, that date is ${dueDateText} (${daysOut} days from today).

Where it's filed: online, at bizfileOnline.sos.ca.gov (California Secretary of State -- ${SOI_FILING_LOCATION_CITATION.url}).

If a Statement of Information isn't filed, California law provides for a $250 penalty once the Secretary of State certifies the delinquency to the Franchise Tax Board (Cal. Rev. & Tax. Code § 19141, checked ${SOI_LATE_FILING_PENALTY_CITATION.checkedDate} -- ${SOI_LATE_FILING_PENALTY_CITATION.url}).

Source for the 90-day filing window: ${citation.case}, checked ${citation.checkedDate} -- ${citation.url}
"${citation.quote}"

${otherReminderNote}

Unsubscribe from these reminders: ${unsubscribeUrl}

-- Groundtruth`;

  return { subject, text };
}

export { isoDate };
