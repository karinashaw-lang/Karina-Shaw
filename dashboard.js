// Groundtruth — MVP_BUILD_PLAN.md Step 18: "simple dashboard +
// repeat-customer loop."
//
// This is a SCREEN inside index.html (screen-dashboard), not a
// separate HTML file, even though the build plan step and this
// project's other secondary pages (sign.html) might suggest one. Two
// concrete reasons, not just following whatever app.js already does:
//
//   1. Every number this screen shows has to be real (Global Rule 12),
//      and the two real sources for it -- detectDrift() and the saved
//      library entries it compares -- both live in app.js's `state`,
//      populated from data/documents.json and data/clauses.json.
//      data/clauses.json alone is ~21MB; app.js already pays that cost
//      once, on this page, for the picker/wizard/output screens. A
//      standalone dashboard.html would have to fetch that same ~21MB a
//      second time, on a page people are meant to open often ("New
//      client? Open the app.") -- a real, avoidable performance-budget
//      regression for a page the plan wants visited repeatedly.
//   2. account.js already extends this same single-page app the same
//      way (a `screen-account` section plus a `dashboard-link`-style
//      nav button, see index.html) rather than being its own page --
//      this screen is architecturally the same kind of thing (reads
//      app.js's state + account.js's accountState), so it follows that
//      existing, load-bearing precedent over the sign.html one (a
//      genuinely standalone page for a signer with no account and no
//      reason to load the corpus at all -- not this screen's situation).
//
// Loaded after both app.js and account.js (see index.html) -- this file
// only reads functions/state they define, and defines no globals either
// of them reads back, so load order only needs to be "after," not
// coordinated further.
//
// Reuses, never reimplements:
//   - loadLibrary() (app.js) for the saved-document list -- works with
//     no account at all, same as the existing My Documents screen.
//   - detectDrift() (app.js) for whether a saved document has an update
//     available -- the exact same comparison My Documents' own drift
//     banner uses, not a second copy of it. The full diff and the
//     "Regenerate" control stay on My Documents (renderLibrary()) --
//     this screen only needs to say THAT something changed, and links
//     there for the rest, rather than duplicating that UI too.
//   - newClientEligibleFields()/blankClientFields()/startNewClientCopy()
//     (app.js) for the "New client" quick action's eligibility and
//     field-blanking -- see app.js's own comment on those for which
//     three documents qualify and why.
//   - previewSoiInitialDueDate() (account.js) for the one date math
//     "upcoming deadlines" needs -- the same preview calculation the
//     SoI reminder opt-in control already shows when someone turns the
//     reminder on, not a new calculation of the 90-day rule.
//
// Works with no account, from local data, exactly like My Documents:
// "Your documents" needs nothing but loadLibrary()/detectDrift(), both
// pure localStorage/in-memory reads. "Upcoming deadlines" is the one
// section that needs a signed-in cloud account -- the SoI reminder
// opt-ins it reads live only in Supabase (supabase/migrations/
// 20261130000000_soi_reminder_optins.sql), the same way account.js's
// own drift-alert-opt-in checkbox and SoI reminder control already
// require sign-in. That split follows Global Rule 2 ("free before
// payment," which account/cloud-sync already draws this exact line
// under) rather than requiring sign-in for the whole screen.

// ---------- "Your documents": health status from detectDrift() ----------
function renderDashboardDocuments(container) {
  const section = document.createElement('div');

  const heading = document.createElement('h2');
  heading.className = 'section-heading';
  heading.textContent = 'Your documents';
  section.appendChild(heading);

  const entries = loadLibrary();
  if (entries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'library-empty';
    empty.textContent = 'Nothing saved yet — generate a document and it will show up here, with whether anything in it has changed since.';
    section.appendChild(empty);
    container.appendChild(section);
    return;
  }

  // detectDrift() is app.js's real comparison (entry.clauseSnapshots
  // against the live corpus) -- called here directly, not reimplemented.
  const withDrift = entries.map(entry => ({ entry, changes: detectDrift(entry) }));
  const updateCount = withDrift.filter(x => x.changes.length > 0).length;
  const currentCount = entries.length - updateCount;

  const summary = document.createElement('p');
  summary.className = updateCount === 0 ? 'consistency-ok' : 'consistency-heading';
  const docWord = `${entries.length} document${entries.length === 1 ? '' : 's'}`;
  summary.textContent = updateCount === 0
    ? `All ${entries.length} of your saved ${entries.length === 1 ? 'document is' : 'documents are'} current.`
    : `${currentCount} of your ${docWord} ${currentCount === 1 ? 'is' : 'are'} current — ${updateCount} update${updateCount === 1 ? '' : 's'} available.`;
  section.appendChild(summary);

  withDrift
    .slice()
    .sort((a, b) => new Date(b.entry.generatedAt) - new Date(a.entry.generatedAt))
    .forEach(({ entry, changes }) => {
      const wrap = document.createElement('div');
      wrap.className = 'library-entry';

      const row = document.createElement('div');
      row.className = 'library-row';

      const info = document.createElement('div');
      const titleEl = document.createElement('div');
      titleEl.className = 'library-row-title';
      titleEl.textContent = entry.title;
      const dateEl = document.createElement('div');
      dateEl.className = 'library-row-date';
      dateEl.textContent = `Saved ${new Date(entry.generatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })} — ${changes.length === 0 ? 'current' : `${changes.length} update${changes.length === 1 ? '' : 's'} available`}`;
      info.appendChild(titleEl);
      info.appendChild(dateEl);
      row.appendChild(info);

      const btnGroup = document.createElement('div');
      btnGroup.style.display = 'flex';
      btnGroup.style.flexWrap = 'wrap';
      btnGroup.style.gap = '8px';
      btnGroup.style.flex = 'none';

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'secondary';
      viewBtn.textContent = 'View';
      viewBtn.setAttribute('aria-label', `View ${entry.title}`);
      viewBtn.addEventListener('click', () => viewLibraryEntry(entry));
      btnGroup.appendChild(viewBtn);

      // The full diff and the one-click "Regenerate" control already
      // live on My Documents (renderDriftBanner(), via renderLibrary())
      // -- linking there rather than rebuilding that UI a second time
      // on this screen.
      if (changes.length > 0) {
        const seeBtn = document.createElement('button');
        seeBtn.type = 'button';
        seeBtn.className = 'secondary';
        seeBtn.textContent = 'See what changed';
        seeBtn.setAttribute('aria-label', `See what changed in ${entry.title}, on My Documents`);
        seeBtn.addEventListener('click', () => {
          renderLibrary();
          showScreen('screen-library');
        });
        btnGroup.appendChild(seeBtn);
      }

      // newClientEligibleFields() (app.js) is the one real test for
      // whether this button should exist at all -- only the three
      // documents the step names, never guessed for others.
      if (newClientEligibleFields(entry.documentId)) {
        const newClientBtn = document.createElement('button');
        newClientBtn.type = 'button';
        newClientBtn.className = 'primary';
        newClientBtn.textContent = 'New client';
        newClientBtn.setAttribute('aria-label', `Start a new client copy of ${entry.title}`);
        newClientBtn.addEventListener('click', () => startNewClientCopy(entry));
        btnGroup.appendChild(newClientBtn);
      }

      row.appendChild(btnGroup);
      wrap.appendChild(row);
      section.appendChild(wrap);
    });

  container.appendChild(section);
}

// ---------- "Upcoming deadlines": SoI reminder opt-ins, already-computed ----------
// Nothing here is computed fresh -- previewSoiInitialDueDate()
// (account.js) is the same preview the SoI reminder opt-in control
// already shows; this just reads back the rows that control wrote to
// supabase, with that same function, and lists the ones still ahead.
function renderUpcomingDeadlines(container) {
  const section = document.createElement('div');

  const heading = document.createElement('h2');
  heading.className = 'section-heading';
  heading.textContent = 'Upcoming deadlines';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'Statement of Information reminders you turned on when you generated a formation document — not a general filing calendar.';
  section.appendChild(desc);

  if (!accountState.configured) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Cloud accounts aren’t turned on for this deployment yet, so there’s nothing to show here.';
    section.appendChild(p);
    container.appendChild(section);
    return;
  }

  if (!accountState.session) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Sign in to see Statement of Information reminders you’ve turned on.';
    section.appendChild(p);
    const signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'secondary';
    signInBtn.textContent = 'Go to Account';
    signInBtn.addEventListener('click', () => {
      renderAccountScreen();
      showScreen('screen-account');
    });
    section.appendChild(signInBtn);
    container.appendChild(section);
    return;
  }

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading…';
  section.appendChild(listEl);
  container.appendChild(section);

  accountState.client
    .from('soi_reminder_optins')
    .select('document_id, formation_date, unsubscribed_at')
    .eq('user_id', accountState.session.user.id)
    .then(({ data, error }) => {
      if (error) { listEl.textContent = `Couldn’t load your reminders: ${error.message}`; return; }

      const now = Date.now();
      const pending = (data || [])
        .filter(row => !row.unsubscribed_at)
        .map(row => ({ row, due: previewSoiInitialDueDate(row.formation_date) }))
        .filter(({ due }) => due && due.getTime() >= now)
        .sort((a, b) => a.due - b.due);

      listEl.innerHTML = '';
      if (pending.length === 0) {
        listEl.innerHTML = '<p class="library-empty">No upcoming deadlines.</p>';
        return;
      }

      const ul = document.createElement('ul');
      ul.style.margin = '0';
      ul.style.paddingLeft = '20px';
      pending.forEach(({ row, due }) => {
        const doc = (state.documents || []).find(d => d.id === row.document_id);
        const title = (doc && doc.title) || row.document_id;
        const li = document.createElement('li');
        li.className = 'library-row-date';
        li.style.marginBottom = '6px';
        const dueText = due.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
        li.textContent = `Initial Statement of Information for ${title} is due around ${dueText}.`;
        ul.appendChild(li);
      });
      listEl.appendChild(ul);
    });
}

// ---------- "Who owes me": MVP_BUILD_PLAN.md Step 18A ----------
// Self-contained on purpose (own heading, own data fetch, own inline
// helpers, no shared state with renderDashboardDocuments()/
// renderUpcomingDeadlines() above beyond the same container element)
// -- this screen is expected to be merged alongside two other glue
// features (Step 18B's expiry radar, Step 18C's roommate hub) also
// touching this file, so every function below is named specifically
// for this one feature (`...WhoOwesMe...`/`...PaymentSchedule...`),
// never a generic name (`renderGlueSection`, `markPaid`) a sibling
// feature's own equally generic name could collide with.
//
// Needs a signed-in cloud account, same as "Upcoming deadlines"
// above: a payment schedule only exists in Supabase
// (payment_trackers/payment_schedule_items,
// supabase/migrations/20261130000002_payment_trackers.sql), never in
// the local-only library. Nothing here parses repaymentTerms/
// paymentSchedule prose or infers anything about missed payments --
// see that migration's header and DECISIONS.md.
//
// paid/remaining/next-due/completed math is a small inline copy of
// supabase/functions/_shared/payment_tracker.mjs's summarizeSchedule()
// -- same "the client keeps its own small duplicate; the shared .mjs
// (reused by send-payment-reminders, proven by
// tests/payments/payment_tracker.js) is the one authoritative copy"
// discipline this file's "Upcoming deadlines" section already follows
// for previewSoiInitialDueDate(), and account.js's
// renderPaymentTrackerOptIn() follows for the seeding math.
function summarizeWhoOwesMeSchedule(items) {
  const sorted = [...items].sort((a, b) => a.installment_number - b.installment_number);
  const paid = sorted.filter(i => i.paid);
  const remaining = sorted.filter(i => !i.paid);
  const next = remaining.length
    ? remaining.reduce((soonest, i) => (new Date(i.due_date) < new Date(soonest.due_date) ? i : soonest))
    : null;
  return {
    totalCount: sorted.length,
    paidCount: paid.length,
    remainingCount: remaining.length,
    nextDue: next,
    completed: sorted.length > 0 && remaining.length === 0,
  };
}

function formatWhoOwesMeCents(cents) {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const WHO_OWES_ME_DOCUMENT_LABELS = {
  promissory_note_between_individuals: 'Promissory note',
  freelance_service_agreement: 'Freelance service agreement',
};

// The one mutation this feature needs ("the payee marks payments
// received," Step 18A.2) -- a direct, RLS-scoped Supabase update from
// the client, no edge function, same "account.js-style mutation"
// pattern renderSessionManagement()'s own sign-out-other-devices call
// uses above. Marking paid is one-way (see the migration's own check
// constraint) -- there is no unmark control.
async function markPaymentScheduleItemPaid(itemId) {
  return accountState.client
    .from('payment_schedule_items')
    .update({ paid: true, paid_at: new Date().toISOString() })
    .eq('id', itemId);
}

function renderWhoOwesMeSection(container) {
  const section = document.createElement('div');

  const heading = document.createElement('h2');
  heading.className = 'section-heading';
  heading.textContent = 'Who owes me';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'Payment schedules you set up for a saved promissory note or freelance service agreement. This records what’s been marked paid and what’s scheduled next — it doesn’t say what a late or missed payment means.';
  section.appendChild(desc);

  if (!accountState.configured) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Cloud accounts aren’t turned on for this deployment yet, so there’s nothing to show here.';
    section.appendChild(p);
    container.appendChild(section);
    return;
  }

  if (!accountState.session) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Sign in, then turn on payment tracking from a saved promissory note or freelance service agreement, to see schedules here.';
    section.appendChild(p);
    const signInBtn = document.createElement('button');
    signInBtn.type = 'button';
    signInBtn.className = 'secondary';
    signInBtn.textContent = 'Go to Account';
    signInBtn.addEventListener('click', () => {
      renderAccountScreen();
      showScreen('screen-account');
    });
    section.appendChild(signInBtn);
    container.appendChild(section);
    return;
  }

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading…';
  section.appendChild(listEl);
  container.appendChild(section);

  loadWhoOwesMeTrackers(listEl);
}

async function loadWhoOwesMeTrackers(listEl) {
  const { data: trackers, error: trackerError } = await accountState.client
    .from('payment_trackers')
    .select('id, agreement_id, document_id, payer_name')
    .eq('user_id', accountState.session.user.id);

  if (trackerError) { listEl.textContent = `Couldn’t load your payment schedules: ${trackerError.message}`; return; }
  if (!trackers || trackers.length === 0) {
    listEl.innerHTML = '<p class="library-empty">No payment schedules yet.</p>';
    return;
  }

  const { data: items, error: itemsError } = await accountState.client
    .from('payment_schedule_items')
    .select('id, tracker_id, installment_number, amount_cents, due_date, paid')
    .in('tracker_id', trackers.map(t => t.id));

  if (itemsError) { listEl.textContent = `Couldn’t load your payment schedules: ${itemsError.message}`; return; }

  listEl.innerHTML = '';
  trackers.forEach(tracker => {
    const trackerItems = (items || []).filter(i => i.tracker_id === tracker.id);
    const summary = summarizeWhoOwesMeSchedule(trackerItems);

    const wrap = document.createElement('div');
    wrap.className = 'library-entry';

    const row = document.createElement('div');
    row.className = 'library-row';

    const info = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.className = 'library-row-title';
    const docLabel = WHO_OWES_ME_DOCUMENT_LABELS[tracker.document_id] || tracker.document_id;
    titleEl.textContent = `${docLabel} — ${tracker.payer_name}`;
    info.appendChild(titleEl);

    const statusEl = document.createElement('div');
    statusEl.className = summary.completed ? 'consistency-ok' : 'library-row-date';
    if (summary.completed) {
      statusEl.textContent = `Paid in full — all ${summary.totalCount} of ${summary.totalCount} payments received.`;
    } else {
      const nextText = summary.nextDue
        ? `next ${formatWhoOwesMeCents(summary.nextDue.amount_cents)} due ${new Date(summary.nextDue.due_date).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`
        : 'no payment currently due';
      statusEl.textContent = `${summary.paidCount} of ${summary.totalCount} received, ${summary.remainingCount} remaining — ${nextText}.`;
    }
    info.appendChild(statusEl);
    row.appendChild(info);

    if (!summary.completed && summary.nextDue) {
      const markBtn = document.createElement('button');
      markBtn.type = 'button';
      markBtn.className = 'primary';
      markBtn.textContent = `Mark payment ${summary.nextDue.installment_number} received`;
      markBtn.setAttribute('aria-label', `Mark payment ${summary.nextDue.installment_number} of ${summary.totalCount} for ${tracker.payer_name} as received`);
      markBtn.addEventListener('click', async () => {
        markBtn.disabled = true;
        markBtn.textContent = 'Saving…';
        const { error } = await markPaymentScheduleItemPaid(summary.nextDue.id);
        if (error) {
          markBtn.disabled = false;
          markBtn.textContent = `Couldn’t save that: ${error.message}`;
          return;
        }
        renderDashboardScreen();
      });
      row.appendChild(markBtn);
    }

    wrap.appendChild(row);
    listEl.appendChild(wrap);
  });
}

// ---------- "Upcoming dates from your documents": Step 18B's expiry radar ----------
// Distinct from "Upcoming deadlines" above (renderUpcomingDeadlines) --
// that section is the LAW-BASED Statement of Information due window,
// computed from a formation date (soi_reminder.mjs's 90-day rule).
// This section is the OTHER kind of date MVP_BUILD_PLAN.md Step 18B
// asks for: a date the user themselves typed into a saved document's
// own field (a lease/sublease end date, a loan's maturity date, a
// HIPAA authorization's expiration date) -- "used as-is and labeled
// user-supplied" (Step 18B.4), never treated as independently
// verified. The two sections read from two different, non-overlapping
// sources (soi_reminder_optins vs. expiry_radar_optins) and cover two
// disjoint field lists by construction, so the same deadline is never
// shown in both -- see EXPIRY_LIKE_DATE_FIELDS' own comment and
// tests/dashboard/expiry_radar.js for the check that proves it.
//
// EXPIRY_LIKE_DATE_FIELDS here is a small inline copy of the
// authoritative registry in
// supabase/functions/_shared/expiry_radar.mjs (same "account.js keeps
// its own small inline copy of the SoI preview math, soi_reminder.mjs
// is the one real computation" convention already established on this
// screen -- there's no bundler on this plain-<script> page to import
// that ESM module through). See that file's own header for exactly
// which launch-set "type": "date" fields were considered and why each
// one left out (dateSigned, historical-event dates, a notice's own
// short-fuse response deadline, articlesFiledDate/statementFiledDate)
// isn't expiry-like.
const EXPIRY_LIKE_DATE_FIELDS = Object.freeze([
  Object.freeze({ documentId: 'residential_lease', fieldId: 'leaseEndDate', label: 'Lease end date' }),
  Object.freeze({ documentId: 'commercial_lease', fieldId: 'leaseEndDate', label: 'Lease end date' }),
  Object.freeze({ documentId: 'sublease_agreement', fieldId: 'subleaseEndDate', label: 'Sublease end date' }),
  Object.freeze({ documentId: 'deed_of_trust_promissory_note', fieldId: 'maturityDate', label: 'Loan maturity date' }),
  Object.freeze({ documentId: 'hipaa_authorization', fieldId: 'expirationDate', label: 'Authorization expiration date' }),
]);

// Pure (no DOM) -- the one place this screen's own render function and
// a future test of just this file could both reach it, same
// "exercised directly, not reimplemented" discipline
// newClientEligibleFields()'s own comment describes. Mirrors
// expiry_radar.mjs's detectExpiryDates() exactly; that file is the
// one with the real test coverage (tests/dashboard/expiry_radar.js),
// since it's importable directly in plain Node and this inline copy
// isn't.
function detectExpiryRadarDates(entries) {
  const out = [];
  (entries || []).forEach(entry => {
    EXPIRY_LIKE_DATE_FIELDS
      .filter(f => f.documentId === entry.documentId)
      .forEach(fieldDef => {
        const raw = entry.answers && entry.answers[fieldDef.fieldId];
        if (!raw) return;
        const parsed = new Date(raw);
        if (isNaN(parsed.getTime())) return;
        out.push({ entry, fieldId: fieldDef.fieldId, label: fieldDef.label, targetDateStr: raw, targetDate: parsed });
      });
  });
  return out;
}

// A small preview of the 60/30/7-day reminder windows, same "preview
// only, not the authoritative send-time computation" role
// previewSoiInitialDueDate() (account.js) plays for the SoI section --
// the real computation send-expiry-reminders actually sends from is
// supabase/functions/_shared/expiry_radar.mjs's
// computeExpiryReminderDates(), covered by tests/dashboard/expiry_radar.js.
function expiryRadarReminderPreview(targetDate) {
  const days = [60, 30, 7].map(n => {
    const d = new Date(targetDate.getTime());
    d.setDate(d.getDate() - n);
    return d;
  });
  return { reminder60Date: days[0], reminder30Date: days[1], reminder7Date: days[2] };
}

function renderExpiryRadar(container) {
  const section = document.createElement('div');

  const heading = document.createElement('h2');
  heading.className = 'section-heading';
  heading.textContent = 'Upcoming dates from your documents';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'Dates you entered while filling out a saved document — a lease or sublease end date, a loan’s maturity date, an authorization’s expiration date. These are exactly what you typed in; Groundtruth hasn’t independently verified them. (The Statement of Information date above is a separate, law-based deadline, not one of these.)';
  section.appendChild(desc);

  const entries = loadLibrary();
  const now = Date.now();
  const detected = detectExpiryRadarDates(entries)
    .filter(d => d.targetDate.getTime() >= now)
    .sort((a, b) => a.targetDate - b.targetDate);

  if (detected.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'library-empty';
    empty.textContent = 'No upcoming dates detected in your saved documents yet.';
    section.appendChild(empty);
    container.appendChild(section);
    return;
  }

  const listEl = document.createElement('div');
  section.appendChild(listEl);
  container.appendChild(section);

  // Opt-in reminders need a cloud row to opt in on (expiry_radar_optins
  // references public.agreements), same gate renderDriftAlertToggles()
  // already applies to its own per-agreement opt-in -- signed in AND
  // this document actually entitled to sync. Facts about the dates
  // themselves render regardless (see the `detected` list built above,
  // which needs neither), same "works with no account" split as the
  // rest of this screen's header comment describes.
  let optinsByKey = new Map();
  const loadOptins = (accountState.configured && accountState.session)
    ? accountState.client
        .from('expiry_radar_optins')
        .select('agreement_id, field_id, reminder_email, unsubscribed_at')
        .eq('user_id', accountState.session.user.id)
        .then(({ data, error }) => {
          if (error) { console.error('Groundtruth: could not load expiry radar opt-ins', error); return; }
          optinsByKey = new Map((data || []).map(r => [`${r.agreement_id}:${r.field_id}`, r]));
        })
    : Promise.resolve();

  loadOptins.then(() => {
    listEl.innerHTML = '';
    detected.forEach(({ entry, fieldId, label, targetDateStr, targetDate }) => {
      const wrap = document.createElement('div');
      wrap.className = 'library-entry';

      const row = document.createElement('div');
      row.className = 'library-row';

      const info = document.createElement('div');
      const titleEl = document.createElement('div');
      titleEl.className = 'library-row-title';
      titleEl.textContent = `${label}: ${targetDate.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
      const dateEl = document.createElement('div');
      dateEl.className = 'library-row-date';
      dateEl.textContent = `${entry.title} — as entered by you (user-supplied, not independently verified).`;
      info.appendChild(titleEl);
      info.appendChild(dateEl);
      row.appendChild(info);

      // "Each reminder links back to the relevant document + the
      // update/renewal path" (Step 18B.3) -- viewLibraryEntry() (app.js)
      // is the exact same "open this saved document" path the
      // "Your documents" section above already links to, not a second
      // document-viewing UI. There's no separate "official link" here
      // -- unlike the SoI case, none of EXPIRY_LIKE_DATE_FIELDS' entries
      // have one (see that list's own comment) -- a sublease end date's
      // only link is back to the document itself.
      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'secondary';
      viewBtn.textContent = 'View document';
      viewBtn.setAttribute('aria-label', `View ${entry.title}`);
      viewBtn.addEventListener('click', () => viewLibraryEntry(entry));
      row.appendChild(viewBtn);
      wrap.appendChild(row);

      if (accountState.configured && accountState.session && isEntitledFor(entry.documentId)) {
        const key = `${entry.id}:${fieldId}`;
        const existing = optinsByKey.get(key);
        wrap.appendChild(renderExpiryRadarOptIn(entry, fieldId, targetDateStr, existing, targetDate));
      }

      listEl.appendChild(wrap);
    });
  });
}

// The opt-in control for one detected date: an "email me reminders"
// checkbox plus a reminder-email field, same shape as
// renderSoiReminderOptIn() (account.js) but per (agreement, field)
// rather than per formation document -- a row only ever exists for a
// field this account has actually turned on.
function renderExpiryRadarOptIn(entry, fieldId, targetDateStr, existing, targetDate) {
  const label = document.createElement('div');
  label.className = 'drift-alert-optin';
  label.style.marginTop = '10px';
  label.style.fontSize = '0.85rem';

  const checkboxRow = document.createElement('div');
  checkboxRow.style.display = 'flex';
  checkboxRow.style.alignItems = 'center';
  checkboxRow.style.gap = '6px';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = !!(existing && !existing.unsubscribed_at);
  const checkboxLabel = document.createElement('span');
  checkboxLabel.textContent = ' Email me reminders 60, 30, and 7 days before this date';
  checkboxRow.appendChild(checkbox);
  checkboxRow.appendChild(checkboxLabel);
  label.appendChild(checkboxRow);

  // expiryRadarReminderPreview() is a preview only (see its own
  // comment) -- just enough to show which three dates the reminders
  // would actually land on, the same "preview right after the control
  // that would act on it" convention the SoI opt-in's updatePreview()
  // already uses.
  const preview = document.createElement('p');
  preview.className = 'library-row-date';
  const { reminder60Date, reminder30Date, reminder7Date } = expiryRadarReminderPreview(targetDate);
  const fmt = d => d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  preview.textContent = `Reminders would go out ${fmt(reminder60Date)}, ${fmt(reminder30Date)}, and ${fmt(reminder7Date)}.`;
  preview.hidden = !checkbox.checked;
  label.appendChild(preview);

  // `wasAlreadyOptedIn` (the row already exists when this control is
  // first rendered) locks the email field read-only: expiry_radar_optins
  // deliberately has no client UPDATE policy at all (see the
  // migration's own comment, same "insert/delete-your-own only"
  // discipline soi_reminder_optins already uses), so there is no RLS-
  // permitted way to edit reminder_email on an existing row from here.
  // Changing it means turning the reminder off (deletes the row) and
  // back on (a fresh insert, with whatever email is typed then) --
  // the same "no resubscribe/no edit, start over" shape
  // unsubscribe-soi-reminder's own one-way opt-out already has.
  const wasAlreadyOptedIn = !!(existing && !existing.unsubscribed_at);

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.placeholder = 'Reminder email address';
  emailInput.setAttribute('aria-label', 'Reminder email address');
  emailInput.value = (existing && existing.reminder_email) || (accountState.session.user && accountState.session.user.email) || '';
  emailInput.hidden = !checkbox.checked;
  emailInput.readOnly = wasAlreadyOptedIn;
  label.appendChild(emailInput);

  const statusEl = document.createElement('span');
  statusEl.className = 'library-row-date';
  statusEl.style.display = 'block';
  if (wasAlreadyOptedIn) statusEl.textContent = 'To change the reminder email, turn this off and back on.';
  label.appendChild(statusEl);

  checkbox.addEventListener('change', () => {
    preview.hidden = !checkbox.checked;
    emailInput.hidden = !checkbox.checked;
    if (checkbox.checked) {
      emailInput.readOnly = false;
      createExpiryRadarOptIn(entry, fieldId, targetDateStr, emailInput, statusEl);
    } else {
      unsubscribeExpiryRadarOptIn(entry, fieldId, statusEl);
    }
  });

  return label;
}

function validExpiryRadarEmail(emailInput, statusEl) {
  const reminderEmail = emailInput.value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reminderEmail)) {
    statusEl.textContent = 'Enter a valid reminder email address.';
    return null;
  }
  return reminderEmail;
}

// Turning the checkbox on: either a brand-new opt-in, or re-opting in
// after a previous unsubscribe (which deletes the row outright, see
// unsubscribeExpiryRadarOptIn below) -- either way there is no
// existing row at this point, so this is always a fresh insert with a
// fresh unsubscribe_token. `upsert` (rather than a plain insert) only
// guards against a rare double-click race, not a real update path --
// consistent with there being no client UPDATE policy on this table
// at all (see the migration's own comment).
function createExpiryRadarOptIn(entry, fieldId, targetDateStr, emailInput, statusEl) {
  const reminderEmail = validExpiryRadarEmail(emailInput, statusEl);
  if (!reminderEmail) return;
  statusEl.textContent = 'Saving…';
  accountState.client.from('expiry_radar_optins').upsert({
    user_id: accountState.session.user.id,
    agreement_id: entry.id,
    document_id: entry.documentId,
    field_id: fieldId,
    target_date: targetDateStr,
    reminder_email: reminderEmail,
    unsubscribed_at: null,
    unsubscribe_token: generateShareToken(),
  }, { onConflict: 'agreement_id,field_id' }).then(({ error }) => {
    statusEl.textContent = error ? `Couldn’t save that: ${error.message}` : 'Saved.';
  });
}

// "Unsubscribing" here just deletes the row -- no account-held opt-in
// has a sent/pending email to preserve a history of the way
// unsubscribe-expiry-reminder's token-based path does for an email
// link, and this already requires the same signed-in session that
// created the row, same as renderDriftAlertOptIn() turning its own
// checkbox back off.
function unsubscribeExpiryRadarOptIn(entry, fieldId, statusEl) {
  statusEl.textContent = 'Turning off…';
  accountState.client.from('expiry_radar_optins')
    .delete()
    .eq('agreement_id', entry.id)
    .eq('field_id', fieldId)
    .eq('user_id', accountState.session.user.id)
    .then(({ error }) => {
      statusEl.textContent = error ? `Couldn’t turn that off: ${error.message}` : '';
    });
}

// ---------- screen entry point ----------
function renderDashboardScreen() {
  const container = document.getElementById('dashboard-content');
  container.innerHTML = '';
  renderDashboardDocuments(container);
  renderUpcomingDeadlines(container);
  renderWhoOwesMeSection(container);
  renderExpiryRadar(container);
  // MVP_BUILD_PLAN.md Step 18C: self-contained in roommate_hub.js (see
  // that file's own header for why), one line added here so this
  // screen's three glue features (18A/18B/18C) each own a clearly
  // distinct function body rather than colliding inside this one.
  if (typeof renderRoommateHubSection === 'function') renderRoommateHubSection(container);
}

document.getElementById('dashboard-link').addEventListener('click', () => {
  renderDashboardScreen();
  showScreen('screen-dashboard');
});
document.getElementById('dashboard-back').addEventListener('click', () => showScreen('screen-picker'));
