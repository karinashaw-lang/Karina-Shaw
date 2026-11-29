// MVP_BUILD_PLAN.md Step 18C: "Roommates join via the existing share
// flow -- no account to view balances and mark payments." The read
// half, mirroring share-view/index.ts one-for-one (read its header
// first): there is no Supabase session here at all -- the token in
// the URL is the only credential, checked here, in code, against the
// live project with the service-role key, which is exactly why
// roommate_ledgers/roommate_ledger_entries/roommate_ledger_payments/
// roommate_rent_reminder_optins have no anon-facing RLS policy at all
// (see 20261201000000_roommate_hub.sql's own comments) -- a direct
// table read was never the intended path in, same as document_shares.
//
// Serves both the owner (who also holds this ledger's own token,
// since they created it) and a roommate who joined by link -- one
// view, one trust model, no separate "am I the owner" branch, which is
// the literal point of reusing the share flow rather than building a
// second one.
//
// Returns the ledger's own stored fields, every entry/payment, the
// list of opted-in reminder roommates (name + due day only -- never
// another roommate's email address, since this is served to anyone
// with the link), and the balances computed by
// ../_shared/roommate_ledger.mjs's computeBalances() -- the same pure
// function roommate_hub.js's client-side copy uses, so a balance
// never means two different things depending on who's looking at it.
//
// Facts only (Step 18C.4): this function returns numbers, names, and
// dates -- it never composes a sentence characterizing what a balance
// or a missed payment means. roommate.js (the page that renders this
// response) is where that copy-lint discipline is actually checked.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project (see DECISIONS.md).
//
// Deploy with verify_jwt: false, same as share-view/share-sign.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';
import { computeBalances } from '../_shared/roommate_ledger.mjs';

Deno.serve(async req => {
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) {
    return new Response(JSON.stringify({ error: 'Missing token' }), { status: 400 });
  }

  // Same generous, per-caller-IP bound share-view uses -- a real
  // viewer may reload or poll a few times, not a login form.
  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'roommate-ledger-view'), 60);
  if (!allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests. Please wait a moment and try again.' }), { status: 429 });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: ledger, error: ledgerErr } = await admin
    .from('roommate_ledgers')
    .select('id, title, roommate_names, split_ratios, total_monthly_rent, created_at')
    .eq('token', token)
    .maybeSingle();

  if (ledgerErr || !ledger) {
    return new Response(JSON.stringify({ error: 'This link is invalid.' }), { status: 404 });
  }

  const [{ data: entries, error: entriesErr }, { data: payments, error: paymentsErr }, { data: optins, error: optinsErr }] = await Promise.all([
    admin
      .from('roommate_ledger_entries')
      .select('id, description, amount, paid_by, split, created_at')
      .eq('ledger_id', ledger.id)
      .order('created_at', { ascending: false }),
    admin
      .from('roommate_ledger_payments')
      .select('id, from_name, to_name, amount, note, created_at')
      .eq('ledger_id', ledger.id)
      .order('created_at', { ascending: false }),
    admin
      .from('roommate_rent_reminder_optins')
      .select('roommate_name, rent_due_day, unsubscribed_at')
      .eq('ledger_id', ledger.id),
  ]);

  if (entriesErr || paymentsErr || optinsErr) {
    return new Response(JSON.stringify({ error: 'Could not load this ledger.' }), { status: 500 });
  }

  const balances = computeBalances(
    ledger.roommate_names || [],
    (entries || []).map(e => ({ amount: e.amount, paidBy: e.paid_by, split: e.split })),
    (payments || []).map(p => ({ fromName: p.from_name, toName: p.to_name, amount: p.amount }))
  );

  return new Response(
    JSON.stringify({
      ledgerId: ledger.id,
      title: ledger.title,
      roommateNames: ledger.roommate_names || [],
      splitRatios: ledger.split_ratios || null,
      totalMonthlyRent: ledger.total_monthly_rent,
      createdAt: ledger.created_at,
      entries: entries || [],
      payments: payments || [],
      // Email addresses are never returned here -- this response is
      // served to anyone holding the link. A roommate confirms/manages
      // their own reminder opt-in through the same token plus their
      // own name, never by seeing anyone else's address.
      reminderOptins: (optins || []).map(o => ({
        roommateName: o.roommate_name,
        rentDueDay: o.rent_due_day,
        active: !o.unsubscribed_at,
      })),
      balances,
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
});
