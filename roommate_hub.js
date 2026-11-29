// Groundtruth — MVP_BUILD_PLAN.md Step 18C: "Roommate hub (glue)."
//
// Loaded after app.js, account.js, and dashboard.js (see index.html) —
// this file only reads state/functions they define (state.documents/
// state.clauses/substitute() from app.js, accountState/
// generateShareToken() from account.js) and defines no globals either
// of them reads back, the same "load order only needs to be 'after'"
// relationship dashboard.js's own header describes for itself.
//
// Scope (Step 18C.1-18C.3), and why it's its own file rather than
// folded into dashboard.js: this step is explicitly expected to land
// alongside two OTHER glue features (18A/18B) also touching
// dashboard.js's own renderDashboardScreen() — a self-contained file
// with one clearly distinct entry point (renderRoommateHubSection(),
// called by a single added line in dashboard.js) is what keeps three
// people's work on the same screen from colliding on the same
// function bodies.
//
//   1. Shared expense ledger: a plain arithmetic ledger (who paid
//      what, split evenly among the agreement's own named roommates —
//      roommate_agreement has no stated split-ratio field today, see
//      ../_shared/roommate_ledger.mjs's own header), explicitly NOT a
//      legal document. The actual recording UI lives on roommate.html
//      (its own standalone page, see that file's header) — this
//      file's job is the opt-in itself (creating the ledger row,
//      scoped to one roommate_agreement library entry) and surfacing
//      its link, not re-implementing the ledger UI a second time here.
//   2. Auto-generated monthly rent receipts: data/documents.json's new
//      rent_receipt document (a minimal, all-drafting launch-set
//      document — see DECISIONS.md for why a full research pass
//      wasn't needed: a receipt asserts no legal claim and California
//      law prescribes no particular receipt format, so there is
//      nothing to source). Rendered here with the exact same
//      substitute()/clause-body templating pattern
//      document_engine.mjs documents and app.js already uses for
//      every other document — see assembleRentReceiptText() below —
//      fed answers computed from this ledger's own stored
//      totalMonthlyRent split evenly among its roommates (never
//      user-typed), with the payment date set to today.
//   3. Rent-due reminders: this file only turns the opt-in on/off
//      (through roommate-ledger-update's set_reminder_optin action, on
//      roommate.html, same as a roommate) — the actual sending is
//      send-rent-reminders/index.ts, modeled on
//      send-soi-reminders/index.ts.
//
// Step 18C.2: "Roommates join via the existing share flow — no
// account to view balances and mark payments; accounts only for cloud
// sync." This file is the "accounts only for cloud sync" half: only a
// signed-in account can opt an agreement into the hub at all (creating
// roommate_ledgers needs an owner_id — see that table's RLS,
// 20261201000000_roommate_hub.sql), because that's the one write that
// actually needs to be synced to the owner's account rather than
// happening through a share link. Every subsequent read or write
// (recording an expense, marking a payment, turning reminders on) goes
// through the SAME roommate.html page and the SAME token-only edge
// functions a roommate with no account uses — including for the owner
// themselves, which is the actual point of reusing the share flow
// rather than building a second, owner-only ledger UI here.
//
// Copy lint discipline (Step 18C.4): every string this file renders is
// a label, a fact, or a link — never a sentence characterizing what a
// balance or a missed rent payment means. Checked by hand against
// lint/advisory_phrases.json/lint/enforcement_phrases.json and covered
// by lint/copy_lint.py's SCAN_FILES, same as dashboard.js/account.js.

// Convenience cache only (never the source of truth — the owner's
// account is, via roommate_ledgers itself): remembers which library
// entry a given ledger token belongs to, purely so this screen doesn't
// have to re-match by title on every render. Wrapped in try/catch like
// every other localStorage use in this project (loadLibrary()'s own
// comment); losing this cache just means falling back to the
// title-match lookup below, not losing any real data.
const ROOMMATE_LEDGER_CACHE_KEY = 'groundtruth-roommate-ledger-cache';

function loadRoommateLedgerCache() {
  try {
    const raw = localStorage.getItem(ROOMMATE_LEDGER_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveRoommateLedgerCache(map) {
  try { localStorage.setItem(ROOMMATE_LEDGER_CACHE_KEY, JSON.stringify(map)); } catch (e) { /* not fatal */ }
}

// Splits roommate1Name/roommate2Name/additionalRoommateNames the same
// way ../supabase/functions/_shared/roommate_ledger.mjs's
// namesFromAgreementAnswers() does. Duplicated, not imported — this
// file runs in the browser with no module loader, the same reason
// document_engine.mjs's logic has its own unmodified copy in app.js
// (see that file's header) rather than being shared across the
// browser/Deno boundary.
function roommateNamesFromAnswers(answers) {
  const names = [];
  const add = raw => {
    const trimmed = (raw || '').trim();
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  add(answers.roommate1Name);
  add(answers.roommate2Name);
  (answers.additionalRoommateNames || '').split(';').forEach(add);
  return names;
}

// Same even-split fallback computeSplit() in roommate_ledger.mjs uses
// when no ratios are given — roommate_agreement has no split-ratio
// field today, so this is the one real case. Kept deliberately small
// (no proportional-ratio branch) since the dashboard only ever needs
// this for a fresh rent receipt's own amount, never for recording a
// real shared expense — that math (including the ratio branch) lives
// once, server-side, in roommate-ledger-update/computeSplit(), and
// this function is not a substitute for it.
function evenSplitShare(totalAmount, names, payerName) {
  if (!names.length) return 0;
  const cents = Math.round((totalAmount || 0) * 100);
  const base = Math.floor(cents / names.length);
  const remainder = cents - base * names.length;
  const idx = names.indexOf(payerName);
  const share = idx === names.length - 1 ? base + remainder : base;
  return share / 100;
}

function roommateFunctionUrl(path) {
  return `${window.GROUNDTRUTH_CONFIG.supabaseUrl}/functions/v1/${path}`;
}

async function fetchRoommateLedgerView(token) {
  const cfg = window.GROUNDTRUTH_CONFIG;
  const res = await fetch(`${roommateFunctionUrl('roommate-ledger-view')}?token=${encodeURIComponent(token)}`, {
    headers: { apikey: cfg.supabaseAnonKey },
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, data };
}

function roommateShareLink(token) {
  const base = window.location.pathname.replace(/index\.html$/, '');
  return `${window.location.origin}${base}roommate.html?token=${token}`;
}

function parseMoneyAnswer(raw) {
  const n = parseFloat(String(raw || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
}

async function createRoommateLedger(entry) {
  const names = roommateNamesFromAnswers(entry.answers || {});
  const token = generateShareToken();
  return accountState.client
    .from('roommate_ledgers')
    .insert({
      owner_id: accountState.session.user.id,
      token,
      document_id: 'roommate_agreement',
      title: entry.title,
      roommate_names: names,
      total_monthly_rent: parseMoneyAnswer(entry.answers && entry.answers.totalMonthlyRent),
    })
    .select('id, token')
    .single();
}

async function findRoommateLedgerForEntry(entry, cache) {
  const cached = cache[entry.id];
  if (cached && cached.token) return cached;
  const { data } = await accountState.client
    .from('roommate_ledgers')
    .select('id, token')
    .eq('owner_id', accountState.session.user.id)
    .eq('title', entry.title)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (data) {
    cache[entry.id] = { id: data.id, token: data.token };
    saveRoommateLedgerCache(cache);
    return cache[entry.id];
  }
  return null;
}

// ---------- rent receipt generation (Step 18C.1/18C.3) ----------
// Reuses app.js's own substitute() (loaded globally — see this file's
// header) against data/documents.json's rent_receipt clauses, exactly
// the document_engine.mjs/app.js clause-templating pattern every other
// document already renders with — not a second rendering engine.
function assembleRentReceiptText(answers) {
  const doc = (state.documents || []).find(d => d.id === 'rent_receipt');
  if (!doc) return null;
  const clauses = state.clauses || [];
  return doc.clauseOrder
    .map(id => clauses.find(c => c.id === id))
    .filter(Boolean)
    .map(c => substitute(c.body, answers))
    .join('\n\n');
}

function currentMonthLongLabel(now) {
  return now.toLocaleDateString('en-US', { year: 'numeric', month: 'long' });
}

// Same neutral, "per the ledger" phrasing
// roommate_ledger.mjs's buildRentReceiptAnswers() uses server-side —
// kept in sync by hand (both are a few lines; see this file's header
// for why this is duplicated rather than imported). States a figure
// and attributes it to the ledger; never a legal claim about what is
// owed.
function buildRentReceiptAnswersClient({ payerName, payeeName, propertyAddress, amountPaid, netForPayer }) {
  const now = new Date();
  const forPeriod = currentMonthLongLabel(now);
  const remainingBalanceNote = netForPayer < 0
    ? `Recorded: $${amountPaid.toFixed(2)} from ${payerName}; $${Math.abs(netForPayer).toFixed(2)} remaining for ${forPeriod} per the ledger.`
    : `Recorded: $${amountPaid.toFixed(2)} from ${payerName}; $0.00 remaining for ${forPeriod} per the ledger.`;
  return {
    payerName,
    payeeName,
    propertyAddress,
    paymentAmount: amountPaid.toFixed(2),
    paymentDate: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    forPeriod,
    remainingBalanceNote,
  };
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function renderGenerateReceiptControl(container, token, entry, roommateNames) {
  const wrap = document.createElement('div');
  wrap.style.marginTop = '8px';

  const select = document.createElement('select');
  roommateNames.forEach(n => {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n;
    select.appendChild(opt);
  });
  wrap.appendChild(select);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'secondary';
  btn.textContent = `Generate ${currentMonthLongLabel(new Date())} rent receipt`;
  wrap.appendChild(btn);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  wrap.appendChild(statusEl);

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    statusEl.textContent = 'Generating…';
    const { ok, data } = await fetchRoommateLedgerView(token);
    btn.disabled = false;
    if (!ok) {
      statusEl.textContent = (data && data.error) || 'Couldn’t load this ledger’s current figures.';
      return;
    }
    const payerName = select.value;
    const amountPaid = evenSplitShare(data.totalMonthlyRent || 0, data.roommateNames || [], payerName);
    const netForPayer = (data.balances && data.balances[payerName]) || 0;
    const answers = buildRentReceiptAnswersClient({
      payerName,
      payeeName: (entry.answers && entry.answers.masterLeaseTenantNames) || data.title,
      propertyAddress: (entry.answers && entry.answers.propertyAddress) || data.title,
      amountPaid,
      netForPayer,
    });
    const text = assembleRentReceiptText(answers);
    if (!text) {
      statusEl.textContent = 'Couldn’t find the rent receipt document in this corpus build.';
      return;
    }
    downloadTextFile(`rent-receipt-${payerName.replace(/\s+/g, '-').toLowerCase()}-${answers.forPeriod.replace(/\s+/g, '-').toLowerCase()}.txt`, text);
    statusEl.textContent = `Generated for ${payerName}, ${answers.forPeriod}.`;
  });

  container.appendChild(wrap);
}

// ---------- one agreement's row in the hub ----------
function renderRoommateHubEntry(container, entry, cache) {
  const row = document.createElement('div');
  row.className = 'library-entry';

  const titleEl = document.createElement('div');
  titleEl.className = 'library-row-title';
  titleEl.textContent = entry.title;
  row.appendChild(titleEl);

  const bodyEl = document.createElement('div');
  bodyEl.textContent = 'Checking for a shared expense ledger…';
  row.appendChild(bodyEl);
  container.appendChild(row);

  findRoommateLedgerForEntry(entry, cache).then(ledger => {
    bodyEl.innerHTML = '';

    if (!ledger) {
      const desc = document.createElement('p');
      desc.className = 'library-row-date';
      desc.textContent = 'Not set up yet. This creates a plain shared expense ledger and a link your roommates can open with no account — it is a utility for tracking payments, not a legal document.';
      bodyEl.appendChild(desc);

      const setupBtn = document.createElement('button');
      setupBtn.type = 'button';
      setupBtn.className = 'primary';
      setupBtn.textContent = 'Set up shared expense ledger';
      bodyEl.appendChild(setupBtn);

      const statusEl = document.createElement('p');
      statusEl.className = 'library-row-date';
      bodyEl.appendChild(statusEl);

      setupBtn.addEventListener('click', async () => {
        setupBtn.disabled = true;
        statusEl.textContent = 'Setting up…';
        const { data, error } = await createRoommateLedger(entry);
        setupBtn.disabled = false;
        if (error || !data) {
          statusEl.textContent = `Couldn’t set this up: ${(error && error.message) || 'unknown error'}`;
          return;
        }
        cache[entry.id] = { id: data.id, token: data.token };
        saveRoommateLedgerCache(cache);
        // Re-render this one row in place, now that a ledger exists.
        const parent = row.parentElement;
        row.remove();
        if (parent) renderRoommateHubEntry(parent, entry, cache);
      });
      return;
    }

    const linkLabel = document.createElement('p');
    linkLabel.className = 'library-row-date';
    linkLabel.textContent = 'Share this link with your roommates — no account needed on their end to view balances or mark payments:';
    bodyEl.appendChild(linkLabel);

    const linkInput = document.createElement('input');
    linkInput.type = 'text';
    linkInput.readOnly = true;
    linkInput.value = roommateShareLink(ledger.token);
    linkInput.style.width = '100%';
    linkInput.addEventListener('click', () => linkInput.select());
    bodyEl.appendChild(linkInput);

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'secondary';
    openBtn.textContent = 'Open shared ledger';
    openBtn.style.marginTop = '8px';
    openBtn.addEventListener('click', () => window.open(roommateShareLink(ledger.token), '_blank', 'noopener'));
    bodyEl.appendChild(openBtn);

    const names = roommateNamesFromAnswers(entry.answers || {});
    if (names.length) {
      renderGenerateReceiptControl(bodyEl, ledger.token, entry, names);
    }
  });
}

// ---------- screen entry point ----------
function renderRoommateHubSection(container) {
  const entries = loadLibrary().filter(e => e.documentId === 'roommate_agreement');
  if (entries.length === 0) return; // nothing to offer this opt-in for

  const section = document.createElement('div');
  section.style.marginTop = '24px';

  const heading = document.createElement('h2');
  heading.className = 'section-heading';
  heading.textContent = 'Roommate expense hub';
  section.appendChild(heading);

  const desc = document.createElement('p');
  desc.className = 'lede';
  desc.textContent = 'An optional, plain utility for tracking shared expenses on a Roommate Agreement — not a legal document, and not a statement of what anyone owes.';
  section.appendChild(desc);

  if (!accountState.configured) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Cloud accounts aren’t turned on for this deployment yet, so a shared ledger can’t be set up here.';
    section.appendChild(p);
    container.appendChild(section);
    return;
  }

  if (!accountState.session) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Sign in to set up a shared expense ledger for a Roommate Agreement. Viewing balances and marking payments never needs an account — only setting the ledger up does, so it can sync to your account.';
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

  const cache = loadRoommateLedgerCache();
  entries.forEach(entry => renderRoommateHubEntry(section, entry, cache));

  container.appendChild(section);
}
