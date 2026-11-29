// Groundtruth — accounts & cloud sync.
//
// Loaded after app.js, and additive to it: with no config.js present
// (the default — see config.example.js), this file renders a plain
// "not turned on for this deployment" state and touches nothing else.
// The browser-only library in app.js keeps working exactly as before
// either way; this layer only adds an optional cloud mirror of it.
//
// When configured, it wraps app.js's addToLibrary/removeFromLibrary/
// clearLibrary so every local change also syncs to Supabase for the
// signed-in user — Postgres row-level security (supabase/schema.sql)
// is what actually enforces that a user can only ever read or write
// their own rows; the anon key here carries no elevated access.

// entitled is now per-document (Set of document ids with an active
// entitlement), not a single account-wide boolean -- Step 8's
// subscription model gave way to per-document purchase on 2026-11-19
// (DECISIONS.md), so "is this account entitled" stopped being a
// meaningful yes/no. isEntitledFor() below is the one place that
// answers the question any call site actually needs.
const accountState = { client: null, session: null, configured: false, entitledDocumentIds: new Set() };

// MVP Step 12.1: the compact, server-side half of app.js's drift
// mechanic -- public.agreements.clause_snapshot deliberately holds
// only {id, checkedDate, status} per clause (see supabase/schema.sql's
// comment on that column), not the full clauseSnapshots app.js's own
// buildClauseSnapshot()/regenerateLibraryEntry() keep client-side
// (title/body/gap/citations too, which a server-side drift cron has
// no use for and shouldn't be shipping around as a bigger payload).
// Every write to `agreements` below trims to this shape before it
// goes over the wire.
function compactClauseSnapshot(clauseSnapshots) {
  return (clauseSnapshots || []).map(c => ({
    id: c.id,
    checkedDate: c.checkedDate || null,
    status: c.status || null,
  }));
}

function isEntitledFor(documentId) {
  return accountState.entitledDocumentIds.has(documentId);
}

function supabaseConfigured() {
  const cfg = window.GROUNDTRUTH_CONFIG;
  return !!(cfg && cfg.supabaseUrl && cfg.supabaseAnonKey && typeof window.supabase !== 'undefined');
}

function initAccount() {
  accountState.configured = supabaseConfigured();

  // Wrapped unconditionally: this just keeps the "My Documents" status
  // line honest (including the plain "not turned on" state), and is a
  // no-op beyond that when there's no cloud client to talk to.
  const originalRenderLibrary = renderLibrary;
  renderLibrary = function () {
    originalRenderLibrary();
    renderLibrarySyncStatus();
  };

  if (!accountState.configured) return;

  accountState.client = window.supabase.createClient(
    window.GROUNDTRUTH_CONFIG.supabaseUrl,
    window.GROUNDTRUTH_CONFIG.supabaseAnonKey
  );

  wrapLibraryFunctions();
  wrapAnalyticsHooks();
  wrapFeedbackHooks();

  accountState.client.auth.getSession().then(async ({ data }) => {
    accountState.session = data.session;
    if (accountState.session) await refreshEntitlement();
    updateAccountNav();
    if (accountState.session) mergeOnSignIn();
  });

  accountState.client.auth.onAuthStateChange(async (event, session) => {
    accountState.session = session;
    accountState.entitledDocumentIds = new Set();
    if (accountState.session) await refreshEntitlement();
    updateAccountNav();
    if (event === 'SIGNED_IN') mergeOnSignIn();
    if (document.getElementById('screen-account').classList.contains('active')) renderAccountScreen();
  });
}

// CA Wedge Plan Step 8: a signed-in session is no longer enough to use
// cloud save/sharing/e-signature -- an active entitlements row is
// (supabase/migrations/20261113000000_entitlements.sql). This reads
// the user's own row, which RLS already permits regardless of status,
// so the UI can say so up front instead of letting someone discover it
// only when a save silently fails. The real enforcement is the RLS
// policy on each write, not this read -- this is purely so the person
// isn't left guessing.
async function refreshEntitlement() {
  accountState.entitledDocumentIds = new Set();
  if (!accountState.session) return;
  const { data, error } = await accountState.client
    .from('entitlements')
    .select('document_id, status, ends_at')
    .eq('user_id', accountState.session.user.id)
    .eq('status', 'active');
  if (error) { console.error('Groundtruth: could not check entitlement status', error); return; }
  const now = Date.now();
  accountState.entitledDocumentIds = new Set(
    (data || [])
      .filter(row => !row.ends_at || new Date(row.ends_at).getTime() > now)
      .map(row => row.document_id)
  );
}

const ENTITLEMENT_REQUIRED_MESSAGE =
  'This needs a purchase of this document. Your document stays saved in this browser either way — see Buy this document in Account to sync it to the cloud.';

function isEntitlementError(error) {
  return !!error && typeof error.message === 'string' && error.message.toLowerCase().includes('row-level security');
}

// MVP_BUILD_INSTRUCTIONS.md items 2.3/2.4: the real, server-side-
// rendered export path. Called from app.js's output-download/-pdf/
// -docx click handlers, which are app.js's own, unchanged client-side
// generation -- this function is what they call FIRST when a backend
// is configured, falling back to that free client-side path only when
// `accountState.configured` is false (no account system at all for
// this deployment -- the static, no-backend demo mode this app has
// always supported, see this file's own header comment). That split,
// not a blanket "always require the backend," is the deliberate,
// logged reading of Global Rule 2 for a deployment where there is no
// backend to require anything from in the first place -- see
// DECISIONS.md.
//
// Returns { ok: true } after triggering a real browser download from
// release-document's signed URL, or { ok: false, reason } for the
// three distinct reasons app.js needs to tell apart to show the right
// message: 'unconfigured' (caller should fall back to local
// generation), 'signed_out', 'not_entitled', or 'error' (message is
// release-document's own error text).
async function releaseAndDownload(documentId, format, filenameBase) {
  if (!accountState.configured) return { ok: false, reason: 'unconfigured' };
  if (!accountState.session) return { ok: false, reason: 'signed_out' };
  if (!isEntitledFor(documentId)) return { ok: false, reason: 'not_entitled' };

  const { data, error } = await accountState.client.functions.invoke('release-document', {
    body: { documentId, format },
  });
  if (error || !data?.url) {
    return { ok: false, reason: 'error', message: (data && data.error) || error?.message || 'Something went wrong generating that file.' };
  }

  try {
    const fileResponse = await fetch(data.url);
    const blob = await fileResponse.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `${filenameBase}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
  } catch (err) {
    return { ok: false, reason: 'error', message: 'Downloaded link could not be fetched -- try again.' };
  }
  return { ok: true };
}

function updateAccountNav() {
  renderLibrarySyncStatus();
}

// ---------- analytics (Phase 8.1) ----------
// "First-party, cookieless event tracking... opt-out honored, no IP
// storage. Never record any field values or sensitive fields." Fires
// regardless of sign-in state -- most usage of this app has no
// account at all, and analytics_events carries no user_id (see its
// migration) for exactly that reason. A no-op whenever cloud accounts
// aren't configured (nowhere to send an event to) or the visitor has
// opted out -- fails closed on a localStorage read error too, since
// "can't tell if they opted out" should mean "don't track," not the
// opposite.
const ANALYTICS_OPT_OUT_KEY = 'groundtruth-analytics-opt-out';

function analyticsOptedOut() {
  try { return localStorage.getItem(ANALYTICS_OPT_OUT_KEY) === 'true'; } catch (e) { return true; }
}

function setAnalyticsOptOut(optOut) {
  try {
    if (optOut) localStorage.setItem(ANALYTICS_OPT_OUT_KEY, 'true');
    else localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
  } catch (e) { /* best-effort only */ }
}

// A random id scoped to sessionStorage, not localStorage -- gone the
// moment the tab closes, generated fresh on the next visit, never sent
// anywhere but this table. It groups one visit's own events together
// (so "slowest screens"/abandonment can be computed from real step
// sequences, not just aggregate counts) without identifying who made
// the visit, which is the whole point of keeping it tab-scoped rather
// than persistent.
function clientSessionId() {
  try {
    let id = sessionStorage.getItem('groundtruth-analytics-session');
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem('groundtruth-analytics-session', id);
    }
    return id;
  } catch (e) {
    return null;
  }
}

// Deliberately no .select() chained onto this insert: analytics_events
// has no SELECT policy for anyone via the anon-key client (by design —
// its migration's own comment explains why), and Postgres requires a
// readable row for a RETURNING-equivalent request even when the
// INSERT's own WITH CHECK passes. Confirmed directly against the live
// project before writing this, not assumed — see DECISIONS.md.
function trackEvent(eventType, fields) {
  if (!accountState.configured || analyticsOptedOut()) return;
  accountState.client.from('analytics_events').insert({ event_type: eventType, client_session_id: clientSessionId(), ...fields })
    .then(({ error }) => { if (error) console.error('Groundtruth: analytics event failed', error); });
}

// Phase 8.1's funnel events, wrapped onto the exact app.js functions
// that are each event's one real trigger point -- renderWizard() is
// the single function every "open a document" path (picker card,
// search result, related-document card) already calls; renderWizardStep()
// is the single function every step transition (first step, Next,
// Back) already calls; renderOutput() is what actually assembles a
// finished document. The 4 export buttons have no named function to
// wrap (each is an anonymous click listener in app.js) -- adding a
// second listener to the same button is simpler and less invasive
// than refactoring four export paths just to make them wrappable.
function wrapAnalyticsHooks() {
  const originalRenderWizard = renderWizard;
  renderWizard = function (resumeStep) {
    originalRenderWizard(resumeStep);
    trackEvent('opened', { document_id: state.document.id });
  };

  const originalRenderWizardStep = renderWizardStep;
  renderWizardStep = function () {
    originalRenderWizardStep();
    trackEvent('step_reached', {
      document_id: state.document.id,
      step_id: state.wizardReviewing ? 'review' : String(state.wizardStepIndex),
    });
  };

  const originalRenderOutput = renderOutput;
  renderOutput = function () {
    originalRenderOutput();
    trackEvent('completed', { document_id: state.document.id });
  };

  // search_query is the one exception to "never record field values" --
  // it's what someone typed into the document search box, never a
  // wizard field's answer, which is exactly the master plan's own
  // "search query text with no field values" wording.
  const originalSearchDocuments = searchDocuments;
  searchDocuments = function (query) {
    const results = originalSearchDocuments(query);
    trackEvent('search', { search_query: query, search_result_count: results.length });
    return results;
  };

  const EXPORT_FORMATS = { 'output-download': 'txt', 'output-download-pdf': 'pdf', 'output-download-docx': 'docx', 'output-export': 'json' };
  Object.keys(EXPORT_FORMATS).forEach(id => {
    const btn = document.getElementById(id);
    if (btn) btn.addEventListener('click', () => trackEvent('exported', { document_id: state.document.id, export_format: EXPORT_FORMATS[id] }));
  });
}

// Shown on the Account screen whenever cloud accounts are configured,
// signed in or not -- analytics isn't tied to an account, so the
// opt-out shouldn't be either.
function renderAnalyticsOptOut(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Usage analytics';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'This deployment records which documents and steps get used, so the project can see what’s confusing or missing — never your answers to any field. Opt out any time; it takes effect immediately, on this device.';
  section.appendChild(desc);

  const label = document.createElement('label');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = analyticsOptedOut();
  checkbox.addEventListener('change', () => setAnalyticsOptOut(checkbox.checked));
  label.appendChild(checkbox);
  label.appendChild(document.createTextNode(' Don’t record my usage'));
  section.appendChild(label);

  container.appendChild(section);
}

// A one-line status at the top of "My Documents" — the same three
// states as the Account screen itself, so someone never has to visit
// Account just to find out whether what they're looking at is synced.
function renderLibrarySyncStatus() {
  const el = document.getElementById('library-sync-status');
  if (!el) return;
  el.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'library-row-date';
  p.style.margin = '0 0 20px';
  if (!accountState.configured) {
    p.textContent = 'Saved to this browser only.';
  } else if (accountState.session && accountState.entitledDocumentIds.size > 0) {
    p.textContent = `Synced to ${accountState.session.user.email} for documents you've purchased. A document you haven't purchased stays saved in this browser only.`;
  } else if (accountState.session) {
    p.textContent = `Saved to this browser only — ${accountState.session.user.email} hasn't purchased any document yet, so nothing syncs to the cloud.`;
  } else {
    p.textContent = 'Saved to this browser only — sign in and purchase a document to sync it across devices.';
  }
  el.appendChild(p);
}

// MVP Step 12.1's opt-in control: "Email me if the law behind this
// document changes." Appears per saved document, next to where drift
// already shows (app.js's own renderDriftBanner() sits in the same
// '.library-entry' wrapper this is appended to) -- but unlike that
// banner, this shows whether or not a drift exists right now, since
// opting in is something to do before the law changes, not after. No
// separate unsubscribe-link/token system: this already requires
// sign-in, so "unsubscribing" is just unchecking this same box again,
// here or from any other signed-in device.
//
// Only rendered for an entry this account can actually sync to the
// cloud (isEntitledFor() -- the same gate syncEntryToCloud() already
// applies) and whose agreements row already exists (present in
// `optedInById`, built from a real query below) -- toggling a
// preference on a row that was never synced would silently do
// nothing, which is worse than not offering the control at all.
function renderDriftAlertOptIn(entryId, optedIn) {
  const label = document.createElement('label');
  label.className = 'drift-alert-optin';
  label.style.display = 'flex';
  label.style.alignItems = 'center';
  label.style.gap = '6px';
  label.style.marginTop = '10px';
  label.style.fontSize = '0.85rem';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = !!optedIn;
  checkbox.addEventListener('change', () => setDriftAlertOptIn(entryId, checkbox.checked, label));
  label.appendChild(checkbox);
  label.appendChild(document.createTextNode(' Email me if the law behind this document changes'));
  return label;
}

function setDriftAlertOptIn(entryId, optedIn, label) {
  if (!accountState.session) return;
  accountState.client.from('agreements')
    .update({ drift_alert_opted_in: optedIn })
    .eq('id', entryId)
    .eq('user_id', accountState.session.user.id)
    .then(({ error }) => {
      if (error) console.error('Groundtruth: could not update drift alert preference', error);
    });
}

// Attaches renderDriftAlertOptIn() to each eligible entry's DOM node
// after app.js's own renderLibrary() has built it (app.js tags each
// entry wrapper with data-entry-id for exactly this -- see its own
// comment there). A single query covers every one of this user's
// agreements rows rather than one request per entry.
function renderDriftAlertToggles() {
  if (!accountState.session) return;
  accountState.client
    .from('agreements')
    .select('id, drift_alert_opted_in')
    .eq('user_id', accountState.session.user.id)
    .then(({ data, error }) => {
      if (error) { console.error('Groundtruth: could not load drift alert preferences', error); return; }
      const optedInById = new Map((data || []).map(r => [r.id, r.drift_alert_opted_in]));
      loadLibrary().forEach(entry => {
        if (!isEntitledFor(entry.documentId)) return;
        if (!optedInById.has(entry.id)) return;
        const wrap = document.querySelector(`.library-entry[data-entry-id="${entry.id}"]`);
        if (!wrap || wrap.querySelector('.drift-alert-optin')) return;
        wrap.appendChild(renderDriftAlertOptIn(entry.id, optedInById.get(entry.id)));
      });
    });
}

// One-time reconciliation the moment a session appears (page load with
// an existing session, or a fresh sign-in): local-only entries get
// pushed up, cloud-only entries get pulled down. Entries that exist in
// both places are left as-is — this is a merge, not an overwrite, so a
// document made before signing in is never silently dropped.
async function mergeOnSignIn() {
  if (!accountState.session) return;
  const userId = accountState.session.user.id;
  const local = loadLibrary();

  const { data: cloudRows, error } = await accountState.client
    .from('agreements')
    .select('*')
    .eq('user_id', userId);
  if (error) { console.error('Groundtruth: could not load cloud documents', error); return; }

  const localIds = new Set(local.map(e => e.id));
  const cloudIds = new Set((cloudRows || []).map(r => r.id));

  const toPush = local.filter(e => !cloudIds.has(e.id));
  if (toPush.length) {
    await accountState.client.from('agreements').upsert(toPush.map(e => ({
      id: e.id,
      user_id: userId,
      document_id: e.documentId,
      title: e.title,
      answers: e.answers,
      clause_snapshot: compactClauseSnapshot(e.clauseSnapshots),
      generated_at: e.generatedAt,
    })));
  }

  const toPull = (cloudRows || [])
    .filter(r => !localIds.has(r.id))
    .map(r => ({ id: r.id, documentId: r.document_id, title: r.title, answers: r.answers, generatedAt: r.generated_at }));
  if (toPull.length) {
    saveLibraryEntries([...local, ...toPull]);
  }

  updateLibraryCount();
  if (document.getElementById('screen-library').classList.contains('active')) renderLibrary();
}

// Wraps (doesn't replace) the plain localStorage functions app.js
// already defines, so every existing call site — the wizard submit
// handler, the library screen's Remove/Clear buttons — keeps working
// unchanged, and just gains a cloud write alongside the local one
// whenever someone is signed in.
function wrapLibraryFunctions() {
  const originalAdd = addToLibrary;
  addToLibrary = function (documentId, title, answers) {
    const entry = originalAdd(documentId, title, answers);
    if (accountState.session) {
      syncEntryToCloud(entry);
      writeAuditLogEntry(entry);
    }
    return entry;
  };

  function syncEntryToCloud(entry) {
    // Not entitled for this document: skip the request entirely rather
    // than let a write we already know will be rejected by RLS
    // round-trip to the server first. renderLibrarySyncStatus() already
    // told the person why.
    if (!isEntitledFor(entry.documentId)) return;
    accountState.client.from('agreements').upsert({
      id: entry.id,
      user_id: accountState.session.user.id,
      document_id: entry.documentId,
      title: entry.title,
      answers: entry.answers,
      clause_snapshot: compactClauseSnapshot(entry.clauseSnapshots),
      generated_at: entry.generatedAt,
    }).then(({ error }) => {
      if (!error) return;
      if (isEntitlementError(error)) {
        // Entitlement lapsed between refreshEntitlement() and this write
        // (e.g. its 30-day window or re-export count ran out mid-session)
        // -- re-check so the status line catches up, rather than leaving
        // it stale.
        accountState.entitledDocumentIds.delete(entry.documentId);
        renderLibrarySyncStatus();
      } else {
        console.error('Groundtruth: cloud save failed', error);
      }
    });
  };

  // Phase 7.3: one append-only audit_log row per generated document —
  // never the field answers themselves (the schema has no column for
  // them), only what the master plan's 7.3 asks for: which document,
  // which corpus snapshot it used, and a fingerprint of the rendered
  // output. Logged once, at the moment a document is first generated
  // (addToLibrary) — not again on regenerateLibraryEntry()'s snapshot
  // refresh, which updates the same saved document rather than
  // generating a new one.
  function writeAuditLogEntry(entry) {
    let outputHash = 'unavailable';
    try { outputHash = hashString(buildPlainText()); } catch (e) { /* best-effort only */ }
    accountState.client.from('audit_log').insert({
      user_id: accountState.session.user.id,
      document_id: entry.documentId,
      corpus_version: entry.corpusVersion || null,
      clause_ids: (entry.clauseSnapshots || []).map(c => c.id),
      clause_checked_dates: Object.fromEntries(
        (entry.clauseSnapshots || []).map(c => [c.id, c.checkedDate || null])
      ),
      output_hash: outputHash,
    }).then(({ error }) => { if (error) console.error('Groundtruth: audit log write failed', error); });
  }

  // MVP Step 12.1: regenerateLibraryEntry() (app.js) already refreshes
  // the local clauseSnapshots/corpusVersion to the live corpus -- this
  // just carries that same refresh to the cloud clause_snapshot column,
  // the same way addToLibrary's wrap above does for a document's first
  // save, so a server-side drift check never keeps citing a baseline
  // the person already brought current from the client.
  const originalRegenerate = regenerateLibraryEntry;
  regenerateLibraryEntry = function (entryId) {
    originalRegenerate(entryId);
    if (!accountState.session) return;
    const entry = loadLibrary().find(e => e.id === entryId);
    if (entry) syncEntryToCloud(entry);
  };

  const originalRemove = removeFromLibrary;
  removeFromLibrary = function (entryId) {
    originalRemove(entryId);
    if (!accountState.session) return;
    accountState.client.from('agreements').delete().eq('id', entryId).eq('user_id', accountState.session.user.id)
      .then(({ error }) => { if (error) console.error('Groundtruth: cloud delete failed', error); });
  };

  const originalClear = clearLibrary;
  clearLibrary = function () {
    originalClear();
    if (!accountState.session) return;
    accountState.client.from('agreements').delete().eq('user_id', accountState.session.user.id)
      .then(({ error }) => { if (error) console.error('Groundtruth: cloud clear failed', error); });
  };

  const originalRenderLibrary = renderLibrary;
  renderLibrary = function () {
    originalRenderLibrary();
    renderLibrarySyncStatus();
    renderDriftAlertToggles();
  };

  // Phase 7.5: the "share for signature" controls live on the output
  // screen, next to the existing local signature section -- wrapped
  // the same way renderLibrary already is, rather than app.js knowing
  // anything about Supabase.
  const originalRenderSignatureSection = renderSignatureSection;
  renderSignatureSection = function () {
    originalRenderSignatureSection();
    renderPurchaseSection();
    renderSoiReminderOptIn();
    renderPaymentTrackerOptIn();
    renderShareSection();
  };
}

// ---------- feedback (Phase 8.2) ----------
// "A feedback control on every output screen" means every visitor,
// signed in or not — feedback.user_id is nullable for exactly this
// reason (see its migration). Wrapped onto renderOutput() the same
// way Phase 8.1's "completed" event is, in its own function so the
// two phases' hooks stay easy to tell apart in the diff/history even
// though both end up chained onto the same call.
function wrapFeedbackHooks() {
  const originalRenderOutput = renderOutput;
  renderOutput = function () {
    originalRenderOutput();
    const container = document.getElementById('feedback-section');
    if (container) renderFeedbackSection(container);
  };
}

const FEEDBACK_CATEGORIES = [
  ['confusing_question', 'A question was confusing'],
  ['wrong_or_outdated', 'Something looks wrong or outdated'],
  ['missing_document', 'I was looking for a different document'],
];

function renderFeedbackSection(container) {
  container.innerHTML = '';
  if (!accountState.configured) return;

  const section = document.createElement('div');
  section.className = 'signature-section';

  const heading = document.createElement('h3');
  heading.textContent = 'Was anything unclear?';
  section.appendChild(heading);

  const categorySelect = document.createElement('select');
  FEEDBACK_CATEGORIES.forEach(([value, label]) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    categorySelect.appendChild(opt);
  });
  section.appendChild(categorySelect);

  // Only shown for "wrong or outdated" — the master plan's own "route
  // ... as a minor finding with the clause id" needs a real clause id
  // to route to, which the database itself now enforces (see the
  // migration's feedback_clause_id_required_for_wrong_or_outdated
  // check) rather than trusting this UI alone to get it right.
  const clauseSelect = document.createElement('select');
  const placeholderOpt = document.createElement('option');
  placeholderOpt.value = '';
  placeholderOpt.textContent = 'Which clause?';
  clauseSelect.appendChild(placeholderOpt);
  (state.document.clauseOrder || []).forEach(entry => {
    const id = clauseEntryId(entry);
    const clause = state.clauses.find(c => c.id === id);
    if (!clause) return;
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = clause.title;
    clauseSelect.appendChild(opt);
  });
  clauseSelect.hidden = categorySelect.value !== 'wrong_or_outdated';
  section.appendChild(clauseSelect);

  categorySelect.addEventListener('change', () => {
    clauseSelect.hidden = categorySelect.value !== 'wrong_or_outdated';
  });

  const textarea = document.createElement('textarea');
  textarea.placeholder = 'Say more (optional)';
  textarea.rows = 3;
  textarea.style.display = 'block';
  textarea.style.width = '100%';
  textarea.style.margin = '10px 0';
  section.appendChild(textarea);

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'secondary';
  submitBtn.textContent = 'Send feedback';
  section.appendChild(submitBtn);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  section.appendChild(statusEl);

  submitBtn.addEventListener('click', async () => {
    if (categorySelect.value === 'wrong_or_outdated' && !clauseSelect.value) {
      statusEl.textContent = 'Pick which clause first.';
      return;
    }
    submitBtn.disabled = true;
    statusEl.textContent = 'Sending…';
    const { error } = await accountState.client.from('feedback').insert({
      user_id: accountState.session ? accountState.session.user.id : null,
      category: categorySelect.value,
      message: textarea.value.trim() || null,
      document_id: state.document.id,
      clause_id: categorySelect.value === 'wrong_or_outdated' ? clauseSelect.value : null,
    });
    submitBtn.disabled = false;
    if (error) {
      statusEl.textContent = `Couldn’t send that: ${error.message}`;
      return;
    }
    statusEl.textContent = 'Thanks — sent.';
    textarea.value = '';
  });

  container.appendChild(section);
}

// ---------- client error reporting (Phase 9.3) ----------
// "A lightweight self-hosted or privacy-respecting service, scrubbing
// field values" -- self-hosted means this project's own Supabase, not
// a third-party SaaS; scrubbing happens here, before anything leaves
// the browser, not trusted to the server side. app.js's
// groundtruthReportError() calls window.groundtruthReportErrorImpl,
// which this file defines -- the same "app.js stays Supabase-unaware,
// account.js is the only thing that talks to it" split as everywhere
// else, and a no-op whenever cloud accounts aren't configured, same as
// analytics/feedback.
//
// A real wizard field value could, in principle, end up inside a JS
// error's message (a thrown validation message that happened to
// interpolate user input, for instance) -- this can't prove a given
// message never does, so it redacts anything shaped like one rather
// than trusting every call site upstream to never pass one through:
// quoted strings over 15 characters and anything email-shaped.
function scrubErrorText(text) {
  if (!text) return text;
  return String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[redacted-email]')
    .replace(/"[^"]{15,}"/g, '"[redacted]"')
    .replace(/'[^']{15,}'/g, '\'[redacted]\'')
    .slice(0, 500);
}

// Keeps only structural location info (function name, file, line,
// column) from a stack trace -- never the inline source-line context
// some browsers append, and never the trace's own first line, which
// just repeats the (already separately scrubbed) error message.
function parseStackFrames(stack) {
  if (!stack) return [];
  return stack.split('\n').slice(1).map(line => {
    const m = line.match(/at\s+(?:(.+?)\s+\()?(.*?):(\d+):(\d+)\)?/);
    if (!m) return null;
    return { fn: m[1] || '(anonymous)', file: (m[2] || '').split('/').pop(), line: Number(m[3]), col: Number(m[4]) };
  }).filter(Boolean).slice(0, 10);
}

window.groundtruthReportErrorImpl = function (details) {
  if (!accountState.configured) return;
  accountState.client.from('error_reports').insert({
    error_name: details.errorName || 'Error',
    message: scrubErrorText(details.message) || '(no message)',
    source_file: details.sourceFile ? details.sourceFile.split('/').pop() : null,
    line_number: details.lineNumber || null,
    column_number: details.columnNumber || null,
    stack_frames: parseStackFrames(details.stack),
    user_agent: navigator.userAgent,
    page: window.location.pathname,
    client_session_id: clientSessionId(),
  }).then(({ error }) => { if (error) console.error('Groundtruth: error report failed to send', error); });
};

function generateShareToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

// Phase 7.5: "share a document by expiring link." Freezes exactly what
// Phase 6.3 already freezes onto a library entry (clauseSnapshots,
// corpusVersion) onto the share row too, so a later corpus change or
// edit to the saved entry never retroactively changes what a signer
// already looked at or signed.
function renderShareSection() {
  const container = document.getElementById('share-section');
  if (!container) return;
  container.innerHTML = '';
  if (!accountState.session) return;
  const entry = currentLibraryEntry();
  if (!entry) return;

  const section = document.createElement('div');
  section.className = 'signature-section';

  const heading = document.createElement('h3');
  heading.textContent = 'Share for signature';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'signature-note';
  desc.textContent = 'Create a link someone else can open to review this document and add their own signature — no account needed on their end. Anyone with the link can sign it once, until it expires. This isn’t a certified e-signature service, and doesn’t determine whether or how a signature is legally binding.';
  section.appendChild(desc);

  const controls = document.createElement('div');
  controls.className = 'signature-controls';

  const expirySelect = document.createElement('select');
  [1, 7, 30].forEach(days => {
    const opt = document.createElement('option');
    opt.value = String(days);
    opt.textContent = `Expires in ${days} day${days === 1 ? '' : 's'}`;
    if (days === 7) opt.selected = true;
    expirySelect.appendChild(opt);
  });
  controls.appendChild(expirySelect);

  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'secondary';
  createBtn.textContent = 'Create share link';
  controls.appendChild(createBtn);
  section.appendChild(controls);

  const resultEl = document.createElement('p');
  resultEl.className = 'library-row-date';
  section.appendChild(resultEl);

  createBtn.addEventListener('click', async () => {
    if (!isEntitledFor(entry.documentId)) {
      resultEl.textContent = ENTITLEMENT_REQUIRED_MESSAGE;
      return;
    }
    createBtn.disabled = true;
    resultEl.textContent = 'Creating link…';
    const days = parseInt(expirySelect.value, 10);
    const token = generateShareToken();
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const { error } = await accountState.client.from('document_shares').insert({
      owner_id: accountState.session.user.id,
      token,
      document_id: entry.documentId,
      title: entry.title,
      answers: entry.answers,
      clause_snapshots: entry.clauseSnapshots || [],
      schema_version: entry.schemaVersion,
      corpus_version: entry.corpusVersion,
      expires_at: expiresAt,
    });
    createBtn.disabled = false;
    if (error) {
      resultEl.textContent = isEntitlementError(error) ? ENTITLEMENT_REQUIRED_MESSAGE : `Couldn’t create that link: ${error.message}`;
      return;
    }
    const base = window.location.pathname.replace(/index\.html$/, '');
    const link = `${window.location.origin}${base}sign.html?token=${token}`;
    resultEl.innerHTML = '';
    const linkInput = document.createElement('input');
    linkInput.type = 'text';
    linkInput.readOnly = true;
    linkInput.value = link;
    linkInput.style.width = '100%';
    linkInput.addEventListener('click', () => linkInput.select());
    resultEl.appendChild(linkInput);
  });

  container.appendChild(section);
}

// Phase 7.5: "a signing audit page." Lists every share this owner has
// created, whether it's been signed, and offers a sealed PDF download
// for the ones that have -- or a revoke (delete) for the ones that
// haven't, early-ending a link rather than waiting out its expiry.
function renderSharedDocuments(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Shared for signature';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading…';
  section.appendChild(listEl);
  container.appendChild(section);

  accountState.client
    .from('document_shares')
    // first_viewed_at (MVP_BUILD_PLAN.md Step 17): set once, server-side,
    // by share-view/index.ts the first time this link is opened -- selected
    // here so the per-share sent/viewed/signed status Step 17.2 asks a
    // dashboard show at a glance is already queryable through this same
    // account-data path, alongside document_signatures' signed_at below,
    // without a dashboard page needing its own separate query shape.
    .select('id, document_id, title, expires_at, created_at, first_viewed_at')
    .eq('owner_id', accountState.session.user.id)
    .order('created_at', { ascending: false })
    .then(async ({ data: shares, error }) => {
      if (error) { listEl.textContent = `Couldn’t load shared documents: ${error.message}`; return; }
      if (!shares || shares.length === 0) { listEl.innerHTML = '<p class="library-empty">Nothing shared yet.</p>'; return; }

      const { data: signatures } = await accountState.client
        .from('document_signatures')
        .select('share_id, signer_name, signature_type, signature_data, signed_at')
        .eq('owner_id', accountState.session.user.id);
      const signatureByShare = new Map((signatures || []).map(s => [s.share_id, s]));

      listEl.innerHTML = '';
      shares.forEach(share => {
        const signature = signatureByShare.get(share.id);
        const expired = new Date(share.expires_at).getTime() < Date.now();
        const row = document.createElement('div');
        row.className = 'library-row';

        const info = document.createElement('div');
        const titleEl = document.createElement('div');
        titleEl.className = 'library-row-title';
        titleEl.textContent = share.title;
        const dateEl = document.createElement('div');
        dateEl.className = 'library-row-date';
        dateEl.textContent = signature
          ? `Signed by ${signature.signer_name} on ${new Date(signature.signed_at).toLocaleDateString()}`
          : expired
            ? `Expired ${new Date(share.expires_at).toLocaleDateString()}`
            : `Awaiting signature — expires ${new Date(share.expires_at).toLocaleDateString()}`;
        info.appendChild(titleEl);
        info.appendChild(dateEl);
        row.appendChild(info);

        const btnGroup = document.createElement('div');
        btnGroup.style.display = 'flex';
        btnGroup.style.gap = '8px';

        if (signature) {
          const pdfBtn = document.createElement('button');
          pdfBtn.type = 'button';
          pdfBtn.className = 'secondary';
          pdfBtn.textContent = 'Download sealed PDF';
          pdfBtn.addEventListener('click', () => downloadSealedPdf(share, signature));
          btnGroup.appendChild(pdfBtn);
        } else {
          const revokeBtn = document.createElement('button');
          revokeBtn.type = 'button';
          revokeBtn.className = 'secondary';
          revokeBtn.textContent = 'Revoke';
          revokeBtn.addEventListener('click', async () => {
            await accountState.client.from('document_shares').delete().eq('id', share.id);
            renderAccountScreen();
          });
          btnGroup.appendChild(revokeBtn);
        }
        row.appendChild(btnGroup);
        listEl.appendChild(row);
      });
    });
}

// Re-fetches the share's full row (the list above only selects enough
// to render the summary) and renders the same buildPdfDocDefinition()
// pdfmake already uses for the live output screen, just fed a snapshot-
// built content object and a certificate page instead of live state.
async function downloadSealedPdf(share, signature) {
  const { data: full, error } = await accountState.client
    .from('document_shares')
    .select('*')
    .eq('id', share.id)
    .single();
  if (error || !full) return;

  const content = buildDocumentContentFromSnapshot({
    title: full.title,
    documentId: full.document_id,
    answers: full.answers,
    clauseSnapshots: full.clause_snapshots,
  });
  const certificate = {
    documentId: full.document_id,
    documentHash: hashString(JSON.stringify(full.clause_snapshots) + JSON.stringify(full.answers)),
    createdAt: full.created_at,
    expiresAt: full.expires_at,
    signature,
  };
  pdfMake.createPdf(buildPdfDocDefinition(content, certificate)).download(`${full.document_id}-signed.pdf`);
}

// Phase 7.3: "make the log viewable and exportable by the user." A
// fresh fetch every time the Account screen is shown, rather than a
// client-side cache — this is the one place the log is read back, so
// there's no staleness to manage by keeping a second copy around.
function renderAuditLog(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Activity log';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'One entry per document you’ve generated while signed in: which document, which version of the corpus it used, and a fingerprint of the output. Never your answers to any field.';
  section.appendChild(desc);

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading…';
  section.appendChild(listEl);
  container.appendChild(section);

  accountState.client
    .from('audit_log')
    .select('*')
    .eq('user_id', accountState.session.user.id)
    .order('created_at', { ascending: false })
    .then(({ data, error }) => {
      if (error) { listEl.textContent = `Couldn't load the activity log: ${error.message}`; return; }
      listEl.innerHTML = '';
      if (!data || data.length === 0) {
        listEl.innerHTML = '<p class="library-empty">Nothing logged yet.</p>';
        return;
      }

      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'secondary';
      exportBtn.textContent = 'Export log as JSON';
      exportBtn.style.marginBottom = '12px';
      exportBtn.addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'groundtruth-activity-log.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });
      listEl.appendChild(exportBtn);

      data.forEach(row => {
        const doc = (state.documents || []).find(d => d.id === row.document_id);
        const rowEl = document.createElement('div');
        rowEl.className = 'library-row';
        const info = document.createElement('div');
        const titleEl = document.createElement('div');
        titleEl.className = 'library-row-title';
        titleEl.textContent = (doc && doc.title) || row.document_id;
        const dateEl = document.createElement('div');
        dateEl.className = 'library-row-date';
        dateEl.textContent = `Generated ${new Date(row.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })} — corpus ${row.corpus_version || 'n/a'}, output ${row.output_hash}`;
        info.appendChild(titleEl);
        info.appendChild(dateEl);
        rowEl.appendChild(info);
        listEl.appendChild(rowEl);
      });
    });
}

// Per-document purchase history (restored 2026-11-19, see
// DECISIONS.md -- this replaces the old single account-wide
// "Upgrade / Manage subscription" section from CA Wedge Plan Step 9,
// which no longer makes sense once entitlement is per document rather
// than per account). There's no single "upgrade your account" product
// anymore, so there's no button here that buys anything -- buying
// happens from the output screen, where a specific document is in
// scope (see renderPurchaseSection below). This section only lists
// what's already been bought, plus a link into Stripe's portal for
// receipts, same create-portal-session edge function as before
// (test mode only -- Global Rule 9).
function renderPurchasesSection(container) {
  const section = document.createElement('div');
  section.style.margin = '16px 0 24px';

  const heading = document.createElement('h3');
  heading.textContent = 'Your purchases';
  section.appendChild(heading);

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading…';
  section.appendChild(listEl);

  accountState.client
    .from('entitlements')
    .select('document_id, status, ends_at, created_at')
    .eq('user_id', accountState.session.user.id)
    .order('created_at', { ascending: false })
    .then(({ data, error }) => {
      if (error) { listEl.textContent = `Couldn't load your purchases: ${error.message}`; return; }
      listEl.innerHTML = '';
      if (!data || data.length === 0) {
        listEl.innerHTML = '<p class="library-empty">Nothing purchased yet — buy a document from its output screen to sync it, share it, or collect a signature on it.</p>';
        return;
      }
      data.forEach(row => {
        const doc = (state.documents || []).find(d => d.id === row.document_id);
        const rowEl = document.createElement('div');
        rowEl.className = 'library-row';
        const info = document.createElement('div');
        const titleEl = document.createElement('div');
        titleEl.className = 'library-row-title';
        titleEl.textContent = (doc && doc.title) || row.document_id;
        const dateEl = document.createElement('div');
        dateEl.className = 'library-row-date';
        const statusText = row.status === 'active'
          ? (row.ends_at ? `active until ${new Date(row.ends_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}` : 'active')
          : row.status;
        dateEl.textContent = `Purchased ${new Date(row.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })} — ${statusText}`;
        info.appendChild(titleEl);
        info.appendChild(dateEl);
        rowEl.appendChild(info);
        listEl.appendChild(rowEl);
      });
    });

  const errEl = document.createElement('p');
  errEl.className = 'incoming-unmatched';

  const portalBtn = document.createElement('button');
  portalBtn.type = 'button';
  portalBtn.className = 'secondary';
  portalBtn.textContent = 'Manage purchases / receipts';
  portalBtn.style.marginTop = '8px';
  portalBtn.addEventListener('click', async () => {
    portalBtn.disabled = true;
    errEl.textContent = '';
    const { data, error } = await accountState.client.functions.invoke('create-portal-session', { body: {} });
    portalBtn.disabled = false;
    if (error || !data?.url) {
      errEl.textContent = (data && data.error) || error?.message || 'Something went wrong. Please try again.';
      return;
    }
    window.location.href = data.url;
  });
  section.appendChild(portalBtn);
  section.appendChild(errEl);

  container.appendChild(section);
}

// Phase 7.5 extension: the actual "buy this document" entry point,
// with real document context in scope -- unlike the old account-wide
// Upgrade button, create-checkout-session now requires a documentId.
// Wrapped onto renderSignatureSection the same way renderShareSection
// already is (wrapLibraryFunctions above), so it shows up on the
// output screen next to the other signed-in-only controls.
function renderPurchaseSection() {
  const container = document.getElementById('purchase-section');
  if (!container) return;
  container.innerHTML = '';
  if (!accountState.session) return;
  const entry = currentLibraryEntry();
  if (!entry || isEntitledFor(entry.documentId)) return;

  const section = document.createElement('div');
  section.className = 'signature-section';

  const heading = document.createElement('h3');
  heading.textContent = 'Buy this document';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'signature-note';
  desc.textContent = 'A one-time purchase of this document unlocks cloud save, every export format, sharing, and e-signature for it — see Pricing for details. Browsing, search, and filling it out stay free either way.';
  section.appendChild(desc);

  const errEl = document.createElement('p');
  errEl.className = 'incoming-unmatched';

  const buyBtn = document.createElement('button');
  buyBtn.type = 'button';
  buyBtn.className = 'primary';
  buyBtn.textContent = 'Buy this document';
  buyBtn.addEventListener('click', async () => {
    buyBtn.disabled = true;
    errEl.textContent = '';
    const { data, error } = await accountState.client.functions.invoke('create-checkout-session', {
      body: { documentId: entry.documentId },
    });
    buyBtn.disabled = false;
    if (error || !data?.url) {
      errEl.textContent = (data && data.error) || error?.message || 'Something went wrong. Please try again.';
      return;
    }
    window.location.href = data.url;
  });
  section.appendChild(buyBtn);
  section.appendChild(errEl);

  container.appendChild(section);
}

// MVP_BUILD_PLAN.md Step 16: "at formation purchase, offer an opt-in
// SoI reminder." Shown on the output screen next to Buy this
// document/Share for signature, for exactly the two CA entity-
// formation documents this corpus's launch set has
// (data/documents.json) -- never for any other document. Not gated on
// isEntitledFor(): the reminder itself is a free compliance nudge, not
// a paywalled feature, so it's offered whether someone is about to
// buy or already owns the document. Collects ONLY what the plan
// allows -- entity type, formation date, reminder email -- nothing
// else: entity type is fixed by which of the two documents this is
// (never asked as free text), formation date is prefilled from the
// document's own articlesFiledDate answer when the person already
// entered one, and the reminder email starts prefilled with the
// signed-in account's email but stays editable, since the plan's
// "reminder email" is its own field, not necessarily the account's.
const SOI_REMINDER_DOCUMENT_ENTITY_TYPES = {
  llc_articles_of_organization: 'llc',
  articles_of_incorporation: 'corporation',
};

// A small, inline preview copy of the due-window math -- just enough
// to show "due [date]" right after typing a formation date. The real,
// authoritative computation this reminder is actually sent from lives
// in one place, supabase/functions/_shared/soi_reminder.mjs
// (imported by the send-soi-reminders edge function at send time, and
// covered by tests/filing/soi_reminder.js); this is only a preview,
// same "app.js/account.js keep their own small inline copy" discipline
// document_engine.mjs's header describes for the analogous client/
// server split elsewhere in this project. Reuses the exact rule this
// corpus already verified (data/clauses.json's `soi_filing_deadlines`
// clause, checkedDate 2026-09-02): an initial Statement of Information
// is due 90 days after the entity's formation articles are filed, the
// same for both entity types.
function previewSoiInitialDueDate(formationDateStr) {
  const raw = (formationDateStr || '').trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  if (isNaN(parsed.getTime())) return null;
  const due = new Date(parsed.getTime());
  due.setDate(due.getDate() + 90);
  return due;
}

function renderSoiReminderOptIn() {
  const container = document.getElementById('soi-reminder-section');
  if (!container) return;
  container.innerHTML = '';
  if (!accountState.session) return;
  const entry = currentLibraryEntry();
  const entityType = entry && SOI_REMINDER_DOCUMENT_ENTITY_TYPES[entry.documentId];
  if (!entry || !entityType) return;

  const section = document.createElement('div');
  section.className = 'signature-section';

  const heading = document.createElement('h3');
  heading.textContent = 'Statement of Information reminder';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'signature-note';
  desc.textContent = 'California requires an initial Statement of Information within 90 days of this entity’s formation articles being filed. Turning this on emails two reminders — 60 days before that date, and 14 days before. Only an entity type, a formation date, and an email address are collected for this; unsubscribe at any time from either email.';
  section.appendChild(desc);

  const checkboxRow = document.createElement('div');
  const optInCheckbox = document.createElement('input');
  optInCheckbox.type = 'checkbox';
  optInCheckbox.id = 'soi-reminder-optin-checkbox';
  const optInLabel = document.createElement('label');
  optInLabel.htmlFor = 'soi-reminder-optin-checkbox';
  optInLabel.textContent = 'Email me these two reminders';
  optInLabel.style.marginLeft = '6px';
  checkboxRow.appendChild(optInCheckbox);
  checkboxRow.appendChild(optInLabel);
  section.appendChild(checkboxRow);

  const formRow = document.createElement('div');
  formRow.className = 'signature-controls';
  formRow.hidden = true;

  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.setAttribute('aria-label', 'Formation date');
  const prefillRaw = (entry.answers && entry.answers.articlesFiledDate) || '';
  const prefillParsed = prefillRaw ? new Date(prefillRaw) : null;
  if (prefillParsed && !isNaN(prefillParsed.getTime())) {
    dateInput.value = prefillParsed.toISOString().slice(0, 10);
  }
  formRow.appendChild(dateInput);

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.placeholder = 'Reminder email address';
  emailInput.setAttribute('aria-label', 'Reminder email address');
  emailInput.value = (accountState.session.user && accountState.session.user.email) || '';
  formRow.appendChild(emailInput);

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'secondary';
  saveBtn.textContent = 'Save reminder';
  formRow.appendChild(saveBtn);
  section.appendChild(formRow);

  const previewEl = document.createElement('p');
  previewEl.className = 'library-row-date';
  section.appendChild(previewEl);

  const resultEl = document.createElement('p');
  resultEl.className = 'library-row-date';
  section.appendChild(resultEl);

  function updatePreview() {
    const due = previewSoiInitialDueDate(dateInput.value);
    previewEl.textContent = due
      ? `Initial filing due ${due.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })} — reminders would go out 60 and 14 days before that date.`
      : '';
  }

  optInCheckbox.addEventListener('change', () => {
    formRow.hidden = !optInCheckbox.checked;
    if (optInCheckbox.checked) updatePreview();
  });
  dateInput.addEventListener('input', updatePreview);

  saveBtn.addEventListener('click', async () => {
    resultEl.textContent = '';
    const formationDate = dateInput.value;
    const reminderEmail = emailInput.value.trim();
    if (!formationDate) {
      resultEl.textContent = 'Enter a formation date first.';
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reminderEmail)) {
      resultEl.textContent = 'Enter a valid reminder email address.';
      return;
    }
    saveBtn.disabled = true;
    resultEl.textContent = 'Saving…';
    const { error } = await accountState.client.from('soi_reminder_optins').insert({
      user_id: accountState.session.user.id,
      document_id: entry.documentId,
      entity_type: entityType,
      formation_date: formationDate,
      reminder_email: reminderEmail,
      unsubscribe_token: generateShareToken(),
    });
    saveBtn.disabled = false;
    if (error) {
      resultEl.textContent = `Couldn’t save that: ${error.message}`;
      return;
    }
    resultEl.textContent = 'Saved — the two reminder emails will go to the address above.';
  });

  container.appendChild(section);
}

// MVP_BUILD_PLAN.md Step 18A: "Who-owes-me tracker (glue)." Same
// "opt-in feature attached to a specific purchased document" shape
// as renderSoiReminderOptIn() just above -- offered on the output
// screen, right after a promissory note or freelance service
// agreement is saved, to whoever signed in (the document's owner is
// the payee being paid, per the step's own framing).
//
// WHY THIS NEVER PARSES repaymentTerms/paymentSchedule: see
// supabase/migrations/20261130000002_payment_trackers.sql's header
// and DECISIONS.md for the full reasoning. Both fields are free-text
// `longtext` prose on these documents (data/documents.json) -- there
// is no structured installment schedule anywhere in either document
// to extract. Turning prose like "12 equal monthly installments of
// $433.34..." into real amounts and dates would be inference about
// what the text means, which the step's own parenthetical rules out.
// So this control never reads either field -- it only ever reads the
// genuinely structured principalAmount/dueDate or contractPrice
// fields, to SEED a small structured form (how many payments, amount
// per payment, due dates) that the person then confirms or edits
// before anything is saved. What ends up stored is always what they
// confirmed, never a parse result.
const PAYMENT_TRACKER_DOCUMENT_FIELDS = {
  // dueDate exists on this document (the final repayment due date),
  // so the seeded schedule is anchored to end on it -- see
  // seedPaymentScheduleInline() below.
  promissory_note_between_individuals: { amountField: 'principalAmount', anchorDateField: 'dueDate', payerNameField: 'borrowerName' },
  // freelance_service_agreement has no due-date field at all, only
  // the free-text paymentSchedule -- so there's nothing to anchor to,
  // and the seed falls back to a plain default (see below).
  freelance_service_agreement: { amountField: 'contractPrice', anchorDateField: null, payerNameField: 'contractorName' },
};

// Small inline copies of supabase/functions/_shared/payment_tracker.mjs's
// parseMoneyToCents()/seedPaymentSchedule() -- same "the client keeps
// its own small duplicate; the one authoritative copy lives in the
// shared .mjs, reused by send-payment-reminders and proven by
// tests/payments/payment_tracker.js" discipline
// previewSoiInitialDueDate() above already follows for
// soi_reminder.mjs. account.js/dashboard.js are loaded as plain
// scripts, not ES modules (see index.html), so importing the .mjs
// directly isn't an option here.
function parseMoneyToCentsInline(raw) {
  const str = (raw || '').trim();
  if (!/\d/.test(str)) return null;
  const value = parseFloat(str.replace(/[^0-9.]/g, ''));
  return isNaN(value) ? null : Math.round(value * 100);
}
function addMonthsInline(date, months) {
  const d = new Date(date.getTime());
  d.setMonth(d.getMonth() + months);
  return d;
}
function seedPaymentScheduleInline({ totalCents, count, anchorDueDate }) {
  const base = Math.floor(totalCents / count);
  const remainder = totalCents - base * count;
  const dates = (anchorDueDate instanceof Date && !isNaN(anchorDueDate.getTime()))
    ? Array.from({ length: count }, (_, i) => addMonthsInline(anchorDueDate, -(count - 1 - i)))
    : Array.from({ length: count }, (_, i) => addMonthsInline(addMonthsInline(new Date(), 1), i));
  return dates.map((dueDate, i) => ({
    installmentNumber: i + 1,
    amountCents: i === count - 1 ? base + remainder : base,
    dueDate,
  }));
}

function renderPaymentTrackerOptIn() {
  const container = document.getElementById('payment-tracker-section');
  if (!container) return;
  container.innerHTML = '';
  if (!accountState.session) return;
  const entry = currentLibraryEntry();
  const fieldMap = entry && PAYMENT_TRACKER_DOCUMENT_FIELDS[entry.documentId];
  if (!entry || !fieldMap) return;

  const section = document.createElement('div');
  section.className = 'signature-section';

  const heading = document.createElement('h3');
  heading.textContent = 'Track payments on this document';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'signature-note';
  desc.textContent = 'Turning this on sets up a payment schedule you define below, so you can mark each payment received and see what’s paid, what’s left, and what’s due next on your dashboard. Nothing here is read from the repayment or payment-schedule text in this document — you enter the schedule yourself, starting from a suggestion built off the amount and date already in this document.';
  section.appendChild(desc);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  statusEl.textContent = 'Checking for an existing schedule…';
  section.appendChild(statusEl);

  const formWrap = document.createElement('div');
  formWrap.hidden = true;
  section.appendChild(formWrap);

  container.appendChild(section);

  // Avoid silently creating a second schedule for the same agreement
  // if this opt-in is opened more than once -- a straightforward
  // query, not a database constraint, since there's a legitimate
  // reason someone might one day want more than one (e.g. a second,
  // later tracker after fully paying off the first), just not by
  // accident from this control.
  accountState.client
    .from('payment_trackers')
    .select('id')
    .eq('agreement_id', entry.id)
    .eq('user_id', accountState.session.user.id)
    .then(({ data, error }) => {
      if (error) { statusEl.textContent = `Couldn’t check for an existing schedule: ${error.message}`; return; }
      if ((data || []).length > 0) {
        statusEl.textContent = 'This document already has a payment schedule — see “Who owes me” on your dashboard.';
        return;
      }
      statusEl.hidden = true;
      formWrap.hidden = false;
      buildForm();
    });

  function buildForm() {
    const totalCents = parseMoneyToCentsInline(entry.answers && entry.answers[fieldMap.amountField]);
    const rawAnchor = fieldMap.anchorDateField ? (entry.answers && entry.answers[fieldMap.anchorDateField]) : null;
    const parsedAnchor = rawAnchor ? new Date(rawAnchor) : null;
    const anchorDueDate = parsedAnchor && !isNaN(parsedAnchor.getTime()) ? parsedAnchor : null;
    const payerName = (entry.answers && entry.answers[fieldMap.payerNameField]) || '';

    if (totalCents === null) {
      const p = document.createElement('p');
      p.className = 'library-empty';
      p.textContent = `Couldn’t read an amount from this document’s ${fieldMap.amountField} field, so a schedule can’t be suggested here.`;
      formWrap.appendChild(p);
      return;
    }

    const countRow = document.createElement('div');
    countRow.className = 'signature-controls';
    const countLabel = document.createElement('label');
    countLabel.textContent = 'Number of payments';
    countLabel.htmlFor = 'payment-tracker-count';
    countLabel.style.marginRight = '6px';
    const countInput = document.createElement('input');
    countInput.type = 'number';
    countInput.id = 'payment-tracker-count';
    countInput.min = '1';
    countInput.max = '60';
    countInput.value = '1';
    countInput.style.width = '70px';
    countRow.appendChild(countLabel);
    countRow.appendChild(countInput);
    formWrap.appendChild(countRow);

    const rowsEl = document.createElement('div');
    formWrap.appendChild(rowsEl);

    function renderRows() {
      const count = Math.max(1, Math.min(60, parseInt(countInput.value, 10) || 1));
      const seeded = seedPaymentScheduleInline({ totalCents, count, anchorDueDate });
      rowsEl.innerHTML = '';
      seeded.forEach(item => {
        const row = document.createElement('div');
        row.className = 'signature-controls';
        row.dataset.installmentNumber = String(item.installmentNumber);

        const label = document.createElement('span');
        label.textContent = `Payment ${item.installmentNumber} of ${count}`;
        label.style.minWidth = '110px';
        row.appendChild(label);

        const amountInput = document.createElement('input');
        amountInput.type = 'text';
        amountInput.className = 'payment-tracker-amount';
        amountInput.setAttribute('aria-label', `Amount for payment ${item.installmentNumber}`);
        amountInput.value = `$${(item.amountCents / 100).toFixed(2)}`;
        row.appendChild(amountInput);

        const dateInput = document.createElement('input');
        dateInput.type = 'date';
        dateInput.className = 'payment-tracker-due-date';
        dateInput.setAttribute('aria-label', `Due date for payment ${item.installmentNumber}`);
        dateInput.value = item.dueDate.toISOString().slice(0, 10);
        row.appendChild(dateInput);

        rowsEl.appendChild(row);
      });
    }
    renderRows();
    // Regenerating on every count change is deliberate and overwrites
    // any amounts/dates already edited below -- the expected order is
    // "pick how many payments, then adjust the suggested rows," not
    // the other way around.
    countInput.addEventListener('change', renderRows);

    const payerEmailRow = document.createElement('div');
    payerEmailRow.className = 'signature-controls';
    const payerEmailInput = document.createElement('input');
    payerEmailInput.type = 'email';
    payerEmailInput.placeholder = `${payerName ? payerName + '’s' : 'Payer’s'} email (optional — only needed for reminders)`;
    payerEmailInput.setAttribute('aria-label', 'Payer’s email address, optional');
    payerEmailRow.appendChild(payerEmailInput);
    formWrap.appendChild(payerEmailRow);

    const reminderRow = document.createElement('div');
    const reminderCheckbox = document.createElement('input');
    reminderCheckbox.type = 'checkbox';
    reminderCheckbox.id = 'payment-tracker-reminders';
    const reminderLabel = document.createElement('label');
    reminderLabel.htmlFor = 'payment-tracker-reminders';
    reminderLabel.style.marginLeft = '6px';
    reminderLabel.textContent = `Email ${payerName || 'the payer'} a reminder a few days before each payment is due`;
    reminderRow.appendChild(reminderCheckbox);
    reminderRow.appendChild(reminderLabel);
    formWrap.appendChild(reminderRow);

    const gapNote = document.createElement('p');
    gapNote.className = 'library-row-date';
    gapNote.textContent = 'This document only collects a name for the other party, not an email — reminders can only be sent if an email is entered above.';
    formWrap.appendChild(gapNote);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'secondary';
    saveBtn.textContent = 'Save payment schedule';
    formWrap.appendChild(saveBtn);

    const resultEl = document.createElement('p');
    resultEl.className = 'library-row-date';
    formWrap.appendChild(resultEl);

    saveBtn.addEventListener('click', async () => {
      resultEl.textContent = '';
      const remindersWanted = reminderCheckbox.checked;
      const payerEmail = payerEmailInput.value.trim();
      if (remindersWanted && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payerEmail)) {
        resultEl.textContent = 'Enter a valid payer email address, or turn off reminders.';
        return;
      }
      const rowEls = Array.from(rowsEl.children);
      const items = [];
      for (const rowEl of rowEls) {
        const amountCents = parseMoneyToCentsInline(rowEl.querySelector('.payment-tracker-amount').value);
        const dueDateStr = rowEl.querySelector('.payment-tracker-due-date').value;
        if (amountCents === null || !dueDateStr) {
          resultEl.textContent = 'Every payment needs an amount and a due date.';
          return;
        }
        items.push({ installment_number: Number(rowEl.dataset.installmentNumber), amount_cents: amountCents, due_date: dueDateStr });
      }

      saveBtn.disabled = true;
      resultEl.textContent = 'Saving…';
      const { data: trackerRow, error: trackerError } = await accountState.client
        .from('payment_trackers')
        .insert({
          user_id: accountState.session.user.id,
          agreement_id: entry.id,
          document_id: entry.documentId,
          payer_name: payerName || 'the other party',
          payer_email: payerEmail || null,
          reminders_opted_in: remindersWanted,
          unsubscribe_token: generateShareToken(),
        })
        .select()
        .single();

      if (trackerError || !trackerRow) {
        saveBtn.disabled = false;
        // The most likely real-world cause: this document hasn't
        // finished syncing to the cloud yet (agreement_id's foreign
        // key has nothing to point to), not a mistake in what was
        // typed above.
        resultEl.textContent = `Couldn’t save that: ${trackerError ? trackerError.message : 'unknown error'}. If this document was just generated, wait a moment for it to finish syncing and try again.`;
        return;
      }

      const { error: itemsError } = await accountState.client
        .from('payment_schedule_items')
        .insert(items.map(item => ({ ...item, user_id: accountState.session.user.id, tracker_id: trackerRow.id })));

      if (itemsError) {
        // Don't leave an empty, schedule-less tracker row behind --
        // the save either fully succeeds or leaves nothing new.
        await accountState.client.from('payment_trackers').delete().eq('id', trackerRow.id);
        saveBtn.disabled = false;
        resultEl.textContent = `Couldn’t save the schedule: ${itemsError.message}`;
        return;
      }

      formWrap.innerHTML = '';
      const doneEl = document.createElement('p');
      doneEl.className = 'library-row-date';
      doneEl.textContent = '‘Who owes me’ on your dashboard now tracks this schedule.';
      formWrap.appendChild(doneEl);
    });
  }
}

// Phase 7.4: session management. "Sign out of other devices" needs no
// edge function — it's the documented signOut({scope:'others'}) call,
// made with the signed-in user's own session, no elevated privilege
// involved. Listing *which* devices needs an edge function instead:
// individual sessions (auth.sessions) aren't exposed through the
// public-schema REST API at any privilege level, only through a
// direct Postgres connection — see supabase/functions/list-sessions.
function renderSessionManagement(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Sessions';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const listEl = document.createElement('div');
  listEl.textContent = 'Loading your signed-in devices…';
  section.appendChild(listEl);

  const revokeBtn = document.createElement('button');
  revokeBtn.type = 'button';
  revokeBtn.className = 'secondary';
  revokeBtn.textContent = 'Sign out of all other devices';
  revokeBtn.style.marginTop = '12px';
  revokeBtn.addEventListener('click', async () => {
    revokeBtn.disabled = true;
    revokeBtn.textContent = 'Signing out other devices…';
    const { error } = await accountState.client.auth.signOut({ scope: 'others' });
    revokeBtn.disabled = false;
    revokeBtn.textContent = error ? `Couldn’t do that: ${error.message}` : 'Signed out of all other devices.';
  });
  section.appendChild(revokeBtn);
  container.appendChild(section);

  callEdgeFunction('list-sessions', { method: 'GET' }).then(({ data, error }) => {
    if (error) {
      listEl.textContent = `Couldn’t load your sessions: ${error}`;
      return;
    }
    const sessions = (data && data.sessions) || [];
    if (sessions.length === 0) {
      listEl.textContent = 'No other session information available yet.';
      return;
    }
    listEl.innerHTML = '';
    sessions.forEach(s => {
      const row = document.createElement('div');
      row.className = 'library-row';
      const info = document.createElement('div');
      const titleEl = document.createElement('div');
      titleEl.className = 'library-row-title';
      titleEl.textContent = (s.current ? 'This device — ' : '') + (s.user_agent || 'Unknown device');
      const dateEl = document.createElement('div');
      dateEl.className = 'library-row-date';
      const last = s.refreshed_at || s.created_at;
      dateEl.textContent = `Last active ${new Date(last).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
      info.appendChild(titleEl);
      info.appendChild(dateEl);
      row.appendChild(info);
      listEl.appendChild(row);
    });
  });
}

// Thin wrapper around calling an edge function with the signed-in
// user's own access token — every edge function this app calls checks
// that token itself (supabase.auth.getUser()), so the anon key alone
// would not be enough to prove who's asking.
async function callEdgeFunction(name, { method = 'POST', body } = {}) {
  try {
    const res = await fetch(`${window.GROUNDTRUTH_CONFIG.supabaseUrl}/functions/v1/${name}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        apikey: window.GROUNDTRUTH_CONFIG.supabaseAnonKey,
        Authorization: `Bearer ${accountState.session.access_token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: (json && json.error) || `HTTP ${res.status}` };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e.message };
  }
}

// Phase 7.4: "data export (all user data as JSON)." Every table a
// signed-in user can read is already readable through their own
// select policy (Phase 7.1) — no edge function needed, this is a
// plain fetch-everything-and-bundle, the same pattern the per-document
// JSON export in app.js already uses for the download itself.
const EXPORTABLE_TABLES = ['agreements', 'document_versions', 'audit_log', 'feedback', 'orders', 'order_items'];

async function fetchAllUserData() {
  const userId = accountState.session.user.id;
  const result = { exportedAt: new Date().toISOString(), email: accountState.session.user.email };
  for (const table of EXPORTABLE_TABLES) {
    const { data, error } = await accountState.client.from(table).select('*').eq('user_id', userId);
    result[table] = error ? { error: error.message } : data;
  }
  result.localLibrary = loadLibrary();
  return result;
}

function renderDataExport(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Export your data';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'Everything stored under your account — every synced document, activity log entry, and order — as one JSON file, plus whatever is saved only in this browser.';
  section.appendChild(desc);

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'secondary';
  exportBtn.textContent = 'Export all my data';
  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true;
    exportBtn.textContent = 'Gathering your data…';
    const data = await fetchAllUserData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'groundtruth-account-data.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    exportBtn.disabled = false;
    exportBtn.textContent = 'Export all my data';
  });
  section.appendChild(exportBtn);
  container.appendChild(section);
}

// Phase 7.4: full account deletion. Requires an edge function
// (supabase/functions/delete-account) because deleting a row from
// auth.users is an admin-only operation — no anon-key client call can
// do it to its own account. Every other table's user_id column was
// built with `references auth.users(id) on delete cascade` (Phase
// 7.1), so deleting the auth user is genuinely sufficient to remove
// every row this account ever wrote — confirmed directly against
// pg_constraint, not assumed.
//
// The receipt is built from a count fetched *before* calling the edge
// function, since there is nothing left to query once the account (and
// the session itself) is gone. A typed confirmation, not a single
// click, is the one real check against an accidental press — the same
// bar GitHub's own "type the repo name" pattern sets for this kind of
// irreversible action.
function renderAccountDeletion(container) {
  const section = document.createElement('div');
  section.style.marginTop = '32px';

  const heading = document.createElement('h2');
  heading.textContent = 'Delete my account';
  heading.style.fontSize = '1.1rem';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'Permanently deletes your account and every row synced to it (documents, versions, activity log, orders). This cannot be undone. Type DELETE below to confirm.';
  section.appendChild(desc);

  const confirmInput = document.createElement('input');
  confirmInput.type = 'text';
  confirmInput.placeholder = 'Type DELETE to confirm';
  confirmInput.id = 'account-delete-confirm';
  section.appendChild(confirmInput);

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'secondary';
  deleteBtn.style.marginTop = '12px';
  deleteBtn.style.marginLeft = '8px';
  deleteBtn.textContent = 'Permanently delete my account';
  deleteBtn.disabled = true;
  confirmInput.addEventListener('input', () => {
    deleteBtn.disabled = confirmInput.value.trim() !== 'DELETE';
  });

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  section.appendChild(deleteBtn);
  section.appendChild(statusEl);
  container.appendChild(section);

  deleteBtn.addEventListener('click', async () => {
    deleteBtn.disabled = true;
    statusEl.textContent = 'Gathering what will be deleted…';
    const summary = await fetchAllUserData();
    const receipt = {
      deletedAt: new Date().toISOString(),
      email: summary.email,
      rowsDeleted: Object.fromEntries(
        EXPORTABLE_TABLES.map(t => [t, Array.isArray(summary[t]) ? summary[t].length : 0])
      ),
    };

    statusEl.textContent = 'Deleting your account…';
    const { error } = await callEdgeFunction('delete-account', { method: 'POST' });
    if (error) {
      statusEl.textContent = `Couldn’t delete your account: ${error}`;
      deleteBtn.disabled = false;
      return;
    }

    const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'groundtruth-deletion-receipt.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    await accountState.client.auth.signOut({ scope: 'local' });
    accountState.session = null;
    statusEl.textContent = '';
    renderAccountScreen();
  });
}

function renderAccountScreen() {
  const el = document.getElementById('account-content');
  el.innerHTML = '';

  if (!accountState.configured) {
    const p = document.createElement('p');
    p.className = 'lede';
    p.textContent = 'Cloud accounts aren’t turned on for this deployment yet — every document you generate is still saved automatically, in this browser only, under "My Documents."';
    el.appendChild(p);
    return;
  }

  if (accountState.session) {
    const p = document.createElement('p');
    p.className = 'lede';
    p.textContent = accountState.entitledDocumentIds.size > 0
      ? `Signed in as ${accountState.session.user.email}. A document you've purchased syncs to your account automatically, and shows up in "My Documents" on any device you sign in from. A document you haven't purchased stays saved in this browser only.`
      : `Signed in as ${accountState.session.user.email}. Cloud sync, sharing, and e-signature need a one-time purchase of that document — nothing you generate leaves this browser until you buy it, from the output screen. Browsing, search, and filling out documents stay free either way.`;
    el.appendChild(p);

    renderPurchasesSection(el);

    const signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.className = 'secondary';
    signOutBtn.textContent = 'Sign out';
    signOutBtn.addEventListener('click', async () => {
      await accountState.client.auth.signOut();
      renderAccountScreen();
    });
    el.appendChild(signOutBtn);

    renderSessionManagement(el);
    renderAuditLog(el);
    renderSharedDocuments(el);
    renderDataExport(el);
    renderAnalyticsOptOut(el);
    renderAccountDeletion(el);
    return;
  }

  const p = document.createElement('p');
  p.className = 'lede';
  p.textContent = 'Sign in to sync your saved documents across devices. No password — we’ll email you a one-time link.';
  el.appendChild(p);

  // Phase 7.4: "account recovery path appropriate for passwordless."
  // There's no password to reset, so the honest answer is to say what
  // actually happens rather than imply a recovery flow that doesn't
  // exist — the same inform-never-advise standard this project holds
  // for legal content, applied to its own account copy.
  const recoveryNote = document.createElement('p');
  recoveryNote.className = 'library-row-date';
  recoveryNote.textContent = 'There’s no password, so there’s nothing to reset: this email address is the only way back into your synced account. If you lose access to it, your synced documents can’t be recovered. Anything saved in this browser under "My Documents" is unaffected either way.';
  el.appendChild(recoveryNote);

  const form = document.createElement('form');
  form.className = 'field';
  form.innerHTML = `
    <label for="account-email">Email</label>
    <input id="account-email" type="email" required placeholder="you@example.com" />
  `;
  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'primary';
  submitBtn.style.marginTop = '12px';
  submitBtn.textContent = 'Send sign-in link';
  form.appendChild(submitBtn);

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const email = document.getElementById('account-email').value.trim();
    if (!email) return;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending…';
    const { error } = await accountState.client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin + window.location.pathname },
    });
    if (error) {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Send sign-in link';
      const err = document.createElement('p');
      err.className = 'incoming-unmatched';
      err.textContent = `Couldn't send that: ${error.message}`;
      el.appendChild(err);
      return;
    }
    el.innerHTML = '';
    const sent = document.createElement('p');
    sent.className = 'consistency-ok';
    sent.textContent = `Check ${email} for a sign-in link.`;
    el.appendChild(sent);
  });

  el.appendChild(form);
  renderAnalyticsOptOut(el);
}

document.getElementById('account-link').addEventListener('click', () => {
  renderAccountScreen();
  showScreen('screen-account');
});
document.getElementById('account-back').addEventListener('click', () => showScreen('screen-picker'));

initAccount();
