// MVP_BUILD_PLAN.md Step 18C: "Shared expense tracking (simple
// arithmetic ledger, no legal content)." Pure, dependency-free
// balance math for the roommate hub -- plain ESM, zero DOM/Node/Deno-
// specific APIs, same discipline document_engine.mjs/soi_reminder.mjs/
// drift_detection.mjs already document and the same reason: imported
// unmodified by the real edge functions
// (roommate-ledger-update/index.ts, send-rent-reminders/index.ts) AND
// by a plain Node test (tests/dashboard/roommate_ledger.js) with no
// Deno runtime involved.
//
// Scope, deliberately: this file answers "who paid what, what split
// does each expense carry, and what does each roommate currently owe
// or get owed, in dollars" -- nothing about whether any amount is
// legally owed, late, or in default. Every function here returns a
// number or a plain {name, amount} pair; nothing here ever returns or
// composes a sentence like "X owes Y" as a legal claim. The sentences
// a caller builds FROM these numbers are each edge function's/
// roommate_hub.js's own job, checked by hand against
// lint/advisory_phrases.json and lint/enforcement_phrases.json per
// Step 18C.4 ("the hub never characterizes the legal effect of a
// payment, balance, or missed rent -- it records and reminds only").
//
// Split ratios: Step 18C.1 says "split evenly or by a stated ratio --
// check the document's fields for whether a split ratio is
// specified." roommate_agreement (data/documents.json) has no
// split-ratio field as of this feature, so computeSplit() below
// always falls back to an even split among the named roommates when
// no ratios object is given -- not a guess, the one behavior the
// document's own fields actually support today. The ratios parameter
// exists so a future stated-ratio field (or a ratio a roommate
// records by hand through roommate_ledgers.split_ratios) is already
// handled, without a second version of this function.

// Splits roommate1Name/roommate2Name/additionalRoommateNames
// (semicolon-separated, same convention the field's own placeholder
// shows: "Taylor Kim; Sam Rivera") into a flat, order-preserving,
// de-duplicated array of names -- the one place this parsing happens,
// reused by both the owner-side opt-in flow (roommate_hub.js) and any
// server-side re-derivation.
export function namesFromAgreementAnswers(answers) {
  const names = [];
  const add = raw => {
    const trimmed = (raw || '').trim();
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  add(answers.roommate1Name);
  add(answers.roommate2Name);
  (answers.additionalRoommateNames || '')
    .split(';')
    .forEach(add);
  return names;
}

// Rounds to the cent, the same way every other money figure in this
// project's user-facing output is stated -- never left as a raw
// floating-point division result.
function roundCents(n) {
  return Math.round(n * 100) / 100;
}

// Splits `amount` among `names`. With no `ratios` (the default for
// every roommate_agreement today, see the file header), splits evenly
// and hands any leftover penny (an amount that doesn't divide evenly,
// e.g. $100 among 3 people) to the LAST named roommate rather than
// silently dropping or double-counting it -- deterministic and the
// shares still sum to exactly `amount` to the cent. With `ratios`
// (a {name: weight} map, weights need not sum to 1), splits
// proportionally to each name's weight, with the same leftover-cent
// assignment for whatever rounding leaves over. A name with no entry
// in `ratios` is treated as weight 0 (owes nothing, consistent with
// "a stated ratio" meaning every roommate's share is explicitly
// given, not inferred for one left out).
export function computeSplit(amount, names, ratios) {
  if (!Array.isArray(names) || names.length === 0) return {};
  const cents = Math.round(amount * 100);

  let weights;
  if (ratios && typeof ratios === 'object') {
    weights = names.map(n => Number(ratios[n]) || 0);
  } else {
    weights = names.map(() => 1);
  }
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (totalWeight <= 0) {
    // No usable ratio at all (e.g. every weight is 0) -- an even
    // split is the one honest fallback, same as "no ratios given."
    weights = names.map(() => 1);
  }
  const effectiveTotalWeight = weights.reduce((a, b) => a + b, 0);

  const rawCents = weights.map(w => (cents * w) / effectiveTotalWeight);
  const flooredCents = rawCents.map(Math.floor);
  let remainder = cents - flooredCents.reduce((a, b) => a + b, 0);

  // Leftover cents go to the names with the largest fractional
  // remainder first (the standard "largest remainder" apportionment
  // method) -- fairer than always handing every leftover cent to the
  // same one person when more than one is left over.
  const order = rawCents
    .map((raw, i) => ({ i, frac: raw - flooredCents[i] }))
    .sort((a, b) => b.frac - a.frac);

  const resultCents = flooredCents.slice();
  for (const { i } of order) {
    if (remainder <= 0) break;
    resultCents[i] += 1;
    remainder -= 1;
  }

  const split = {};
  names.forEach((name, i) => {
    split[name] = roundCents(resultCents[i] / 100);
  });
  return split;
}

// The pure balance computation: given the roommate list and every
// recorded entry/payment, how much each roommate has effectively paid
// toward the group's shared expenses versus their own running share
// of them. Returns {name: netAmount} where a positive number is this
// roommate's running credit (paid in more than their recorded share)
// and a negative number is their running shortfall against what the
// ledger's own entries assigned them -- plain arithmetic, stated here
// with completely neutral field names (`net`), never as "owes" or
// "is owed," so nothing calling this function is one step away from
// accidentally printing a legal characterization.
//
// entries: [{ amount, paidBy, split: {name: shareAmount} }]
// payments: [{ fromName, toName, amount }] -- a direct settle-up
// between two roommates, moves `amount` of running balance from
// fromName to toName.
export function computeBalances(names, entries, payments) {
  const net = {};
  (names || []).forEach(n => { net[n] = 0; });

  (entries || []).forEach(entry => {
    const payer = entry.paidBy;
    if (!(payer in net)) net[payer] = 0;
    net[payer] = roundCents(net[payer] + Number(entry.amount || 0));
    const split = entry.split || {};
    Object.keys(split).forEach(name => {
      if (!(name in net)) net[name] = 0;
      net[name] = roundCents(net[name] - Number(split[name] || 0));
    });
  });

  (payments || []).forEach(payment => {
    const from = payment.fromName;
    const to = payment.toName;
    if (!(from in net)) net[from] = 0;
    if (!(to in net)) net[to] = 0;
    net[from] = roundCents(net[from] + Number(payment.amount || 0));
    net[to] = roundCents(net[to] - Number(payment.amount || 0));
  });

  return net;
}

// The one piece of date math the monthly rent reminder/receipt needs:
// which calendar month (as a plain "YYYY-MM" label) `now` falls in,
// and whether `now` is on or after this ledger's rent_due_day for
// that month -- not whether a reminder "should" be sent (that's
// dueReminderThisMonth's job, mirroring soi_reminder.mjs's own
// dueReminderKind() split between "compute the date" and "decide if
// it's due").
export function currentMonthLabel(now) {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

// True exactly when `now` has reached (or passed) `rentDueDay` of its
// own calendar month and this month's reminder hasn't already been
// sent (lastSentForMonth !== the current month label) -- the same
// "at most one per month, never back-filled past its own window"
// discipline soi_reminder.mjs's dueReminderKind() documents, adapted
// to a recurring monthly reminder instead of two fixed one-time ones.
export function dueReminderThisMonth(now, rentDueDay, lastSentForMonth) {
  const label = currentMonthLabel(now);
  if (lastSentForMonth === label) return false;
  return now.getUTCDate() >= rentDueDay;
}

// Builds the plain-fact answers object a rendered rent_receipt
// document needs (data/documents.json's rent_receipt fields), from
// this ledger's own stored data plus one entry/payment-derived
// amount and a plain English month label -- never a sentence
// asserting what's legally owed. `netForPayer` is this payer's
// current net balance from computeBalances() (negative = running
// shortfall against their recorded share, 0 or positive = none), used
// only to state a plain, neutral running total, exactly the
// "recorded: $X from [name], $Y remaining per the ledger" shape
// Step 18C.4's acceptance example gives -- never "you owe," never a
// legal conclusion.
export function buildRentReceiptAnswers({ payerName, payeeName, propertyAddress, amountPaid, paymentDateIso, monthLabel, netForPayer }) {
  const paymentDate = new Date(paymentDateIso);
  const forPeriod = monthLabel; // e.g. "November 2026", caller formats
  const remainingBalanceNote = typeof netForPayer === 'number'
    ? (netForPayer < 0
      ? `Recorded: $${amountPaid.toFixed(2)} from ${payerName}; $${Math.abs(netForPayer).toFixed(2)} remaining for ${forPeriod} per the ledger.`
      : `Recorded: $${amountPaid.toFixed(2)} from ${payerName}; $0.00 remaining for ${forPeriod} per the ledger.`)
    : '';
  return {
    payerName,
    payeeName,
    propertyAddress,
    paymentAmount: amountPaid.toFixed(2),
    paymentDate: paymentDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    forPeriod,
    remainingBalanceNote,
  };
}
