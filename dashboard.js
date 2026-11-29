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

// ---------- screen entry point ----------
function renderDashboardScreen() {
  const container = document.getElementById('dashboard-content');
  container.innerHTML = '';
  renderDashboardDocuments(container);
  renderUpcomingDeadlines(container);
  renderWhoOwesMeSection(container);
}

document.getElementById('dashboard-link').addEventListener('click', () => {
  renderDashboardScreen();
  showScreen('screen-dashboard');
});
document.getElementById('dashboard-back').addEventListener('click', () => showScreen('screen-picker'));
