// MVP_BUILD_PLAN.md Step 18A: "Who-owes-me tracker (glue)." The pure
// logic for the payment-schedule opt-in, shared the same way
// document_engine.mjs/soi_reminder.mjs already are: plain ESM, zero
// DOM/Node/Deno-specific APIs, importable unmodified by a browser, by
// Deno.serve (the send-payment-reminders edge function), and by a
// plain Node test (tests/payments/payment_tracker.js). account.js and
// dashboard.js each keep their own much smaller inline copy of just
// the preview/summary math they need on screen -- same "the client
// keeps a small duplicate, this file is the one place a reminder
// email's facts and the send-time computation can drift" discipline
// soi_reminder.mjs's own header documents and
// tests/release_document/test_document_engine_parity.js proves for
// document_engine.mjs.
//
// WHY THIS FILE NEVER PARSES repaymentTerms/paymentSchedule: see
// supabase/migrations/20261130000002_payment_trackers.sql's header
// and DECISIONS.md. Those two fields (data/documents.json) are
// free-text `longtext` -- prose like "12 equal monthly installments
// of $433.34, beginning January 1, 2027" -- not a structured
// schedule. Turning that prose into amounts and dates would be
// inference about what the text means, which Step 18A's own
// parenthetical ("no inference about legal meaning") rules out.
// Nothing in this file reads repaymentTerms or paymentSchedule at
// all. seedPaymentSchedule() below only ever reads principalAmount/
// dueDate or contractPrice -- the genuinely structured, already-typed
// money/date fields on the same two documents -- to compute a
// starting point the person then confirms or edits before anything is
// saved; the schedule actually stored is always what they confirmed,
// never a parse result.

// ---------- money ----------

// "$5,000" / "$2,500.50" -> cents. Strips everything but digits and
// the decimal point, same tolerant parsing app.js's own `money`
// placeholder format implies (data/documents.json's principalAmount/
// contractPrice fields are always a plain "$" + digits, optionally
// with thousands commas, per their own placeholder/example values --
// see data/documents.json). Returns null, not a guess, for anything
// that doesn't contain at least one digit.
export function parseMoneyToCents(raw) {
  const str = (raw || '').trim();
  if (!/\d/.test(str)) return null;
  const cleaned = str.replace(/[^0-9.]/g, '');
  const value = parseFloat(cleaned);
  if (isNaN(value)) return null;
  return Math.round(value * 100);
}

export function centsToDisplay(cents) {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ---------- seeding a structured schedule from the document's own fields ----------

export function addMonths(date, months) {
  const d = new Date(date.getTime());
  d.setMonth(d.getMonth() + months);
  return d;
}

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

// Pure. Given a total amount (cents) and a payment count, and
// OPTIONALLY an anchor due date already present on the document
// (promissory_note_between_individuals' own dueDate field --
// freelance_service_agreement has no due-date field at all, so it's
// omitted there), returns the seeded schedule: one
// {installmentNumber, amountCents, dueDate (Date)} per payment.
//
// Amounts: split evenly, remainder (from integer-cents division)
// added to the LAST installment so the sum always equals the real
// total exactly -- never a rounding drift the person has to notice
// and fix themselves.
//
// Dates: when an anchor is given, the schedule is spaced monthly
// ENDING on that anchor date -- the last installment lands exactly on
// the document's own final-repayment due date, and earlier
// installments count back one month at a time from it. This is a
// deliberate, logged choice (DECISIONS.md, Global Rule 15: real
// ambiguity, most conservative/explicit option) among several
// reasonable ways to turn one anchor date into N dates; it's shown to
// the person as an editable starting point, not stored until they
// confirm or change it, so the choice only has to be a sensible
// default, not a correct inference.
//
// With no anchor (freelance_service_agreement), there is no document
// field to seed a date from at all, so the first payment defaults to
// 30 days from `today` (also spaced monthly after that) -- the same
// "a neutral, clearly-a-placeholder default, never presented as
// derived from something the person typed" choice, logged the same
// way.
export function seedPaymentSchedule({ totalCents, count, anchorDueDate, today }) {
  if (!Number.isInteger(count) || count < 1) throw new Error('count must be a positive integer');
  if (!Number.isInteger(totalCents) || totalCents < 0) throw new Error('totalCents must be a non-negative integer');

  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;

  let dates;
  if (anchorDueDate instanceof Date && !isNaN(anchorDueDate.getTime())) {
    // Count back from the anchor so installment `count` lands on it.
    dates = Array.from({ length: count }, (_, i) => addMonths(anchorDueDate, -(count - 1 - i)));
  } else {
    const start = addMonths(today instanceof Date && !isNaN(today.getTime()) ? today : new Date(), 1); // ~30 days out, by whole months
    dates = Array.from({ length: count }, (_, i) => addMonths(start, i));
  }

  return dates.map((dueDate, i) => ({
    installmentNumber: i + 1,
    amountCents: i === count - 1 ? base + remainder : base,
    dueDate,
  }));
}

// ---------- paid / remaining / next-due, and completion ----------

// Pure. `items` is the shape payment_schedule_items rows already are
// (installment_number, amount_cents, due_date, paid) -- this is the
// one place "paid/remaining/next-due per agreement" (Step 18A.2) is
// actually computed, reused by both dashboard.js's
// renderWhoOwesMeSection() and send-payment-reminders. No
// "completed" flag is read or written here or anywhere in the schema
// (see the migration's own closing comment) -- completed is simply
// `remainingCount === 0`, computed fresh from the real rows every
// time, so it can never drift out of sync with them.
export function summarizeSchedule(items) {
  const sorted = [...items].sort((a, b) => a.installment_number - b.installment_number);
  const paid = sorted.filter(i => i.paid);
  const remaining = sorted.filter(i => !i.paid);
  const paidCents = paid.reduce((sum, i) => sum + i.amount_cents, 0);
  const remainingCents = remaining.reduce((sum, i) => sum + i.amount_cents, 0);
  const next = remaining.length
    ? remaining.reduce((soonest, i) => (new Date(i.due_date) < new Date(soonest.due_date) ? i : soonest))
    : null;
  return {
    totalCount: sorted.length,
    paidCount: paid.length,
    remainingCount: remaining.length,
    paidCents,
    remainingCents,
    nextDue: next, // the full row (installment_number, amount_cents, due_date), or null once completed
    completed: sorted.length > 0 && remaining.length === 0,
  };
}

// ---------- the one reminder email (facts only; see Step 18A.3) ----------

export const PAYMENT_REMINDER_OFFSET_DAYS = 3;

const DOCUMENT_LABELS = {
  promissory_note_between_individuals: 'promissory note',
  freelance_service_agreement: 'freelance service agreement',
};

// Facts-only email copy, same discipline as soi_reminder.mjs's
// buildSoiReminderEmail(): states which installment, for which
// document, how much, and when -- never characterizes a missed
// payment, never says what the reader should do, never "you can
// sue"/"your rights" (Step 18A.3's own explicit bans; see
// lint/advisory_phrases.json / lint/enforcement_phrases.json, checked
// by hand against this text since this is a new generated-copy file
// -- see DECISIONS.md). Framed as a system message about a schedule
// the payee set up, not a message from the payee, so (per the step's
// own wording) "the lender isn't the bad guy."
export function buildPaymentReminderEmail({ installmentNumber, totalCount, documentId, payerName, amountCents, dueDate, unsubscribeUrl }) {
  const docLabel = DOCUMENT_LABELS[documentId] || 'agreement';
  const dueDateText = dueDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const amountText = centsToDisplay(amountCents);

  const subject = `Payment ${installmentNumber} of ${totalCount} for the ${docLabel} is due ${dueDateText}`;
  const text = `Hi ${payerName || ''},

This is an automatic reminder about a payment schedule, not a message from anyone, and not legal advice.

Payment ${installmentNumber} of ${totalCount} on the ${docLabel} is scheduled for ${amountText}, due ${dueDateText}.

This reminder states the schedule as entered. It doesn't say what happens if a payment is early, late, or missed.

Unsubscribe from these reminders: ${unsubscribeUrl}

-- Groundtruth`;

  return { subject, text };
}
