// Groundtruth — shared roommate expense ledger, no-account view
// (MVP_BUILD_PLAN.md Step 18C). Deliberately standalone, same
// reasoning sign.js's own header gives for itself: a roommate opening
// a link they were sent has no account and no reason to download the
// full app. Everything on this page comes from the
// roommate-ledger-view/roommate-ledger-update edge functions,
// token-authenticated, no session — the owner who created this
// ledger opens the exact same link and sees the exact same page,
// which is the actual point of Step 18C.2 ("join via the existing
// share flow").
//
// Plain utility, not a legal document (Step 18C.3): every string this
// file writes to the page is a fact (a name, a dollar amount, a date)
// or a label on a form control — never a sentence characterizing
// what a balance or a missed payment means (Step 18C.4). Checked by
// hand against lint/advisory_phrases.json/lint/enforcement_phrases.json
// and covered by lint/copy_lint.py's SCAN_FILES, the same as
// sign.js/dashboard.js.

function getToken() {
  return new URLSearchParams(window.location.search).get('token');
}

function configured() {
  return !!(window.GROUNDTRUTH_CONFIG && window.GROUNDTRUTH_CONFIG.supabaseUrl && window.GROUNDTRUTH_CONFIG.supabaseAnonKey);
}

async function fetchLedger(token) {
  const cfg = window.GROUNDTRUTH_CONFIG;
  try {
    const res = await fetch(`${cfg.supabaseUrl}/functions/v1/roommate-ledger-view?token=${encodeURIComponent(token)}`, {
      headers: { apikey: cfg.supabaseAnonKey },
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data: json };
  } catch (e) {
    return { ok: false, status: 0, data: { error: 'Couldn’t reach the server — check your connection and try again.' } };
  }
}

async function postLedgerUpdate(token, action, payload) {
  const cfg = window.GROUNDTRUTH_CONFIG;
  try {
    const res = await fetch(`${cfg.supabaseUrl}/functions/v1/roommate-ledger-update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseAnonKey },
      body: JSON.stringify({ token, action, ...payload }),
    });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data: json };
  } catch (e) {
    return { ok: false, status: 0, data: { error: 'Couldn’t reach the server — check your connection and try again.' } };
  }
}

function renderMessage(container, text) {
  container.innerHTML = '';
  const p = document.createElement('p');
  p.className = 'lede';
  p.textContent = text;
  container.appendChild(p);
}

function money(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

// Neutral, arithmetic-only phrasing — states the recorded figure and
// attributes it to the ledger itself ("per the ledger"), never a
// legal claim about what is owed. Matches Step 18C.4's own example
// ("recorded: $X from [name], $Y remaining per the ledger").
function balanceLine(name, net) {
  if (net >= 0) {
    return `${name}: recorded ${money(net)} more paid in than their running share, per the ledger.`;
  }
  return `${name}: ${money(Math.abs(net))} remains unmatched against their running share, per the ledger.`;
}

function renderBalances(container, roommateNames, balances) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Running balances';
  section.appendChild(h2);
  const note = document.createElement('p');
  note.className = 'lede';
  note.textContent = 'A plain running total from the expenses and payments recorded below — not a statement of what anyone owes.';
  section.appendChild(note);
  const ul = document.createElement('ul');
  roommateNames.forEach(name => {
    const li = document.createElement('li');
    li.textContent = balanceLine(name, balances[name] || 0);
    ul.appendChild(li);
  });
  section.appendChild(ul);
  container.appendChild(section);
}

function renderEntries(container, entries) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Shared expenses recorded';
  section.appendChild(h2);
  if (!entries.length) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Nothing recorded yet.';
    section.appendChild(p);
  } else {
    const ul = document.createElement('ul');
    entries.forEach(e => {
      const li = document.createElement('li');
      const splitText = Object.entries(e.split || {}).map(([n, a]) => `${n}: ${money(a)}`).join(', ');
      li.textContent = `${new Date(e.created_at).toLocaleDateString()} — ${e.description}: ${money(e.amount)} paid by ${e.paid_by}. Split — ${splitText}.`;
      ul.appendChild(li);
    });
    section.appendChild(ul);
  }
  container.appendChild(section);
}

function renderPayments(container, payments) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Payments recorded';
  section.appendChild(h2);
  if (!payments.length) {
    const p = document.createElement('p');
    p.className = 'library-empty';
    p.textContent = 'Nothing recorded yet.';
    section.appendChild(p);
  } else {
    const ul = document.createElement('ul');
    payments.forEach(p => {
      const li = document.createElement('li');
      li.textContent = `${new Date(p.created_at).toLocaleDateString()} — ${p.from_name} paid ${p.to_name} ${money(p.amount)}${p.note ? ` (${p.note})` : ''}.`;
      ul.appendChild(li);
    });
    section.appendChild(ul);
  }
  container.appendChild(section);
}

function nameSelect(names) {
  const sel = document.createElement('select');
  names.forEach(n => {
    const opt = document.createElement('option');
    opt.value = n;
    opt.textContent = n;
    sel.appendChild(opt);
  });
  return sel;
}

function renderAddExpenseForm(container, token, roommateNames, onAdded) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Record a shared expense';
  section.appendChild(h2);

  const descInput = document.createElement('input');
  descInput.type = 'text';
  descInput.placeholder = 'What was it for? (e.g., groceries)';
  section.appendChild(descInput);

  const amountInput = document.createElement('input');
  amountInput.type = 'number';
  amountInput.step = '0.01';
  amountInput.min = '0.01';
  amountInput.placeholder = 'Amount paid';
  section.appendChild(amountInput);

  const paidBySelect = nameSelect(roommateNames);
  section.appendChild(paidBySelect);

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'primary';
  addBtn.textContent = 'Record expense';
  section.appendChild(addBtn);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  section.appendChild(statusEl);

  addBtn.addEventListener('click', async () => {
    const description = descInput.value.trim();
    const amount = parseFloat(amountInput.value);
    if (!description || !(amount > 0)) {
      statusEl.textContent = 'Enter a description and an amount greater than zero.';
      return;
    }
    addBtn.disabled = true;
    statusEl.textContent = 'Recording…';
    const { ok, data } = await postLedgerUpdate(token, 'add_expense', { description, amount, paidBy: paidBySelect.value });
    addBtn.disabled = false;
    if (!ok) {
      statusEl.textContent = (data && data.error) || 'Something went wrong — try again.';
      return;
    }
    descInput.value = '';
    amountInput.value = '';
    statusEl.textContent = 'Recorded.';
    onAdded();
  });

  container.appendChild(section);
}

function renderAddPaymentForm(container, token, roommateNames, onAdded) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Record a payment between roommates';
  section.appendChild(h2);

  const fromSelect = nameSelect(roommateNames);
  section.appendChild(fromSelect);
  const toLabel = document.createElement('span');
  toLabel.textContent = ' paid ';
  section.appendChild(toLabel);
  const toSelect = nameSelect(roommateNames);
  if (roommateNames.length > 1) toSelect.selectedIndex = 1;
  section.appendChild(toSelect);

  const amountInput = document.createElement('input');
  amountInput.type = 'number';
  amountInput.step = '0.01';
  amountInput.min = '0.01';
  amountInput.placeholder = 'Amount';
  section.appendChild(amountInput);

  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.placeholder = 'Note (optional)';
  section.appendChild(noteInput);

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'primary';
  addBtn.textContent = 'Record payment';
  section.appendChild(addBtn);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  section.appendChild(statusEl);

  addBtn.addEventListener('click', async () => {
    const fromName = fromSelect.value;
    const toName = toSelect.value;
    const amount = parseFloat(amountInput.value);
    if (fromName === toName) {
      statusEl.textContent = 'Choose two different roommates.';
      return;
    }
    if (!(amount > 0)) {
      statusEl.textContent = 'Enter an amount greater than zero.';
      return;
    }
    addBtn.disabled = true;
    statusEl.textContent = 'Recording…';
    const { ok, data } = await postLedgerUpdate(token, 'add_payment', { fromName, toName, amount, note: noteInput.value.trim() || undefined });
    addBtn.disabled = false;
    if (!ok) {
      statusEl.textContent = (data && data.error) || 'Something went wrong — try again.';
      return;
    }
    amountInput.value = '';
    noteInput.value = '';
    statusEl.textContent = 'Recorded.';
    onAdded();
  });

  container.appendChild(section);
}

function renderReminderOptinForm(container, token, roommateNames, reminderOptins) {
  const section = document.createElement('div');
  const h2 = document.createElement('h2');
  h2.textContent = 'Rent-due reminders (optional)';
  section.appendChild(h2);
  const note = document.createElement('p');
  note.className = 'lede';
  note.textContent = 'A monthly email stating this ledger’s recorded rent amount and due day, with a link back here. Facts only — never a notice that a payment is missed or late.';
  section.appendChild(note);

  const activeNames = new Set((reminderOptins || []).filter(o => o.active).map(o => o.roommateName));

  const nameSelectEl = nameSelect(roommateNames);
  section.appendChild(nameSelectEl);

  const emailInput = document.createElement('input');
  emailInput.type = 'email';
  emailInput.placeholder = 'Email address';
  section.appendChild(emailInput);

  const dayInput = document.createElement('input');
  dayInput.type = 'number';
  dayInput.min = '1';
  dayInput.max = '28';
  dayInput.placeholder = 'Day of month rent is due (1–28)';
  section.appendChild(dayInput);

  const optinBtn = document.createElement('button');
  optinBtn.type = 'button';
  optinBtn.className = 'secondary';
  optinBtn.textContent = 'Turn on reminders';
  section.appendChild(optinBtn);

  const statusEl = document.createElement('p');
  statusEl.className = 'library-row-date';
  statusEl.textContent = activeNames.size
    ? `Currently on for: ${Array.from(activeNames).join(', ')}.`
    : 'Not turned on for anyone on this ledger yet.';
  section.appendChild(statusEl);

  optinBtn.addEventListener('click', async () => {
    const roommateName = nameSelectEl.value;
    const reminderEmail = emailInput.value.trim();
    const rentDueDay = parseInt(dayInput.value, 10);
    if (!reminderEmail || !rentDueDay || rentDueDay < 1 || rentDueDay > 28) {
      statusEl.textContent = 'Enter an email address and a day of month between 1 and 28.';
      return;
    }
    optinBtn.disabled = true;
    const { ok, data } = await postLedgerUpdate(token, 'set_reminder_optin', { roommateName, reminderEmail, rentDueDay });
    optinBtn.disabled = false;
    if (!ok) {
      statusEl.textContent = (data && data.error) || 'Something went wrong — try again.';
      return;
    }
    statusEl.textContent = `Reminders are on for ${roommateName}.`;
  });

  container.appendChild(section);
}

function renderLedger(container, data, token) {
  container.innerHTML = '';

  const titleEl = document.createElement('h2');
  titleEl.textContent = data.title;
  container.appendChild(titleEl);

  if (data.totalMonthlyRent) {
    const rentNote = document.createElement('p');
    rentNote.className = 'library-row-date';
    rentNote.textContent = `Total monthly rent recorded for this ledger: ${money(data.totalMonthlyRent)}.`;
    container.appendChild(rentNote);
  }

  renderBalances(container, data.roommateNames, data.balances);
  renderEntries(container, data.entries);
  renderPayments(container, data.payments);

  const reload = async () => {
    const { ok, data: fresh } = await fetchLedger(token);
    if (ok) renderLedger(container, fresh, token);
  };

  renderAddExpenseForm(container, token, data.roommateNames, reload);
  renderAddPaymentForm(container, token, data.roommateNames, reload);
  renderReminderOptinForm(container, token, data.roommateNames, data.reminderOptins);
}

async function init() {
  const container = document.getElementById('roommate-content');
  const token = getToken();

  if (!configured()) {
    renderMessage(container, 'Cloud accounts aren’t turned on for this deployment, so there’s no shared ledger to open here.');
    return;
  }
  if (!token) {
    renderMessage(container, 'This link is missing its token and can’t be opened.');
    return;
  }

  const { ok, status, data } = await fetchLedger(token);
  if (!ok) {
    if (status === 404) renderMessage(container, 'This link is invalid — it may have been removed.');
    else renderMessage(container, (data && data.error) || 'Couldn’t open this ledger.');
    return;
  }

  renderLedger(container, data, token);
}

init().catch(() => {
  renderMessage(document.getElementById('roommate-content'), 'Something went wrong loading this page.');
});
