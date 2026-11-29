// MVP_BUILD_PLAN.md Step 18C: the write half of the roommate hub's
// share flow, mirroring share-sign/index.ts's token-only, no-session
// trust model (read its header first) -- the token in the body is the
// only credential, checked here against the live project with the
// service-role key. Every real write to roommate_ledger_entries/
// roommate_ledger_payments/roommate_rent_reminder_optins goes through
// this one function (see 20261201000000_roommate_hub.sql's own
// comment on why those tables carry no client insert/update policy at
// all, owner included) -- the owner records their own expenses and
// payments through the exact same link and the exact same action
// shapes a roommate with no account uses, which is the actual point
// of "join via the existing share flow," not just how a roommate gets
// in.
//
// Three actions, one shape, rather than three separate functions --
// chosen because all three write to the same ledger behind the same
// token check, and keeping them together is what makes "one place
// understands this ledger's token" literally true rather than
// aspirational:
//   - add_expense: records a shared expense, computing and freezing
//     its split with ../_shared/roommate_ledger.mjs's computeSplit()
//     at insert time (see that function's header for why the split is
//     frozen, not recomputed later).
//   - add_payment: records a direct roommate-to-roommate settle-up.
//   - set_reminder_optin: upserts this roommate's monthly rent-due
//     reminder opt-in (email + due day). Unsubscribing is deliberately
//     NOT an action here -- it has its own narrowly-scoped
//     unsubscribe-rent-reminder function (token-only, one-way), the
//     same separation send-soi-reminders/unsubscribe-soi-reminder
//     already keep.
//
// Facts only (Step 18C.4): this function validates and stores numbers
// and names; it never writes or returns a sentence characterizing
// what a balance or a missed payment means. The only free-text field
// accepted anywhere here is an expense's own `description` (what was
// bought) and a payment's optional `note` -- both the recorder's own
// words about a real-world expense, not this project's voice, the
// same way a library entry's own typed answers already aren't
// run through copy_lint.py.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project (see DECISIONS.md).
//
// Deploy with verify_jwt: false, same as share-view/share-sign.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';
import { computeSplit } from '../_shared/roommate_ledger.mjs';

function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

interface Body {
  token?: string;
  action?: 'add_expense' | 'add_payment' | 'set_reminder_optin';
  description?: string;
  amount?: number;
  paidBy?: string;
  fromName?: string;
  toName?: string;
  note?: string;
  roommateName?: string;
  reminderEmail?: string;
  rentDueDay?: number;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

Deno.serve(async req => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  // Tighter than roommate-ledger-view, since every action here writes
  // -- same 20/min figure share-sign's own comment reasons about for a
  // real submitter who may retry once or twice, not an invitation to
  // spam a shared ledger.
  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'roommate-ledger-update'), 20);
  if (!allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests. Please wait a moment and try again.' }), { status: 429 });
  }

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid request body' }), { status: 400 });
  }

  const { token, action } = body;
  if (!token || !action) {
    return new Response(JSON.stringify({ error: 'Missing token or action' }), { status: 400 });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: ledger, error: ledgerErr } = await admin
    .from('roommate_ledgers')
    .select('id, roommate_names, split_ratios')
    .eq('token', token)
    .maybeSingle();

  if (ledgerErr || !ledger) {
    return new Response(JSON.stringify({ error: 'This link is invalid.' }), { status: 404 });
  }

  const names: string[] = ledger.roommate_names || [];

  if (action === 'add_expense') {
    const { description, amount, paidBy } = body;
    if (!description || typeof amount !== 'number' || amount <= 0 || !paidBy) {
      return new Response(JSON.stringify({ error: 'Missing or invalid expense fields' }), { status: 400 });
    }
    if (!names.includes(paidBy)) {
      return new Response(JSON.stringify({ error: 'paidBy is not one of this ledger’s named roommates' }), { status: 400 });
    }
    const split = computeSplit(amount, names, ledger.split_ratios || null);
    const { data: inserted, error: insertErr } = await admin
      .from('roommate_ledger_entries')
      .insert({ ledger_id: ledger.id, description, amount, paid_by: paidBy, split })
      .select('id, description, amount, paid_by, split, created_at')
      .single();
    if (insertErr) {
      return new Response(JSON.stringify({ error: insertErr.message }), { status: 500 });
    }
    return new Response(JSON.stringify({ entry: inserted }), { headers: { 'Content-Type': 'application/json' } });
  }

  if (action === 'add_payment') {
    const { fromName, toName, amount, note } = body;
    if (!fromName || !toName || typeof amount !== 'number' || amount <= 0) {
      return new Response(JSON.stringify({ error: 'Missing or invalid payment fields' }), { status: 400 });
    }
    if (fromName === toName) {
      return new Response(JSON.stringify({ error: 'fromName and toName must differ' }), { status: 400 });
    }
    const { data: inserted, error: insertErr } = await admin
      .from('roommate_ledger_payments')
      .insert({ ledger_id: ledger.id, from_name: fromName, to_name: toName, amount, note: note || null })
      .select('id, from_name, to_name, amount, note, created_at')
      .single();
    if (insertErr) {
      return new Response(JSON.stringify({ error: insertErr.message }), { status: 500 });
    }
    return new Response(JSON.stringify({ payment: inserted }), { headers: { 'Content-Type': 'application/json' } });
  }

  if (action === 'set_reminder_optin') {
    const { roommateName, reminderEmail, rentDueDay } = body;
    if (!roommateName || !reminderEmail || !EMAIL_RE.test(reminderEmail) || !Number.isInteger(rentDueDay) || rentDueDay! < 1 || rentDueDay! > 28) {
      return new Response(JSON.stringify({ error: 'Missing or invalid reminder opt-in fields' }), { status: 400 });
    }
    if (!names.includes(roommateName)) {
      return new Response(JSON.stringify({ error: 'roommateName is not one of this ledger’s named roommates' }), { status: 400 });
    }

    // One opt-in row per (ledger, roommate name): re-submitting the
    // same roommate's name re-activates it (clears any prior
    // unsubscribed_at) rather than creating a duplicate row -- the
    // same "turning the checkbox back on" semantics account.js's own
    // drift-alert opt-in uses, except this roommate has no session to
    // read a prior row back from, so the upsert itself has to decide.
    const { data: existing } = await admin
      .from('roommate_rent_reminder_optins')
      .select('id')
      .eq('ledger_id', ledger.id)
      .eq('roommate_name', roommateName)
      .maybeSingle();

    if (existing) {
      const { data: updated, error: updateErr } = await admin
        .from('roommate_rent_reminder_optins')
        .update({ reminder_email: reminderEmail, rent_due_day: rentDueDay, unsubscribed_at: null })
        .eq('id', existing.id)
        .select('roommate_name, rent_due_day')
        .single();
      if (updateErr) {
        return new Response(JSON.stringify({ error: updateErr.message }), { status: 500 });
      }
      return new Response(JSON.stringify({ optin: updated }), { headers: { 'Content-Type': 'application/json' } });
    }

    const { data: inserted, error: insertErr } = await admin
      .from('roommate_rent_reminder_optins')
      .insert({
        ledger_id: ledger.id,
        roommate_name: roommateName,
        reminder_email: reminderEmail,
        rent_due_day: rentDueDay,
        unsubscribe_token: generateToken(),
      })
      .select('roommate_name, rent_due_day')
      .single();
    if (insertErr) {
      return new Response(JSON.stringify({ error: insertErr.message }), { status: 500 });
    }
    return new Response(JSON.stringify({ optin: inserted }), { headers: { 'Content-Type': 'application/json' } });
  }

  return new Response(JSON.stringify({ error: 'Unknown action' }), { status: 400 });
});
