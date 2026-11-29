// MVP_BUILD_PLAN.md Step 18C: "rent-due reminders for opted-in
// roommates." Follows send-soi-reminders/index.ts's own pattern
// exactly (read its header first): same no-public-access, cron-secret
// gated shape (verify_jwt: false, an X-Cron-Secret header takes the
// place of a session), same "mark the row sent before moving on, log
// loudly rather than risk a duplicate send" discipline, same
// CAN-SPAM-relevant secrets (RESEND_API_KEY/RESEND_FROM_ADDRESS/
// OWNER_REPLY_TO_EMAIL/OWNER_MAILING_ADDRESS) reused by the exact same
// names send-review-requests established, rather than inventing new
// ones for the same purpose, plus its own
// ROOMMATE_RENT_REMINDER_CRON_SECRET (a separate, independently
// revocable secret from SOI_REMINDER_CRON_SECRET/
// DRIFT_ALERT_CRON_SECRET, same reasoning each of those gives for
// having its own).
//
// Differs from send-soi-reminders in exactly one way the plan itself
// requires: this reminder is RECURRING (once a month, for as long as
// the roommate stays opted in), not a fixed one-time pair of
// reminders before a single due date -- see
// ../_shared/roommate_ledger.mjs's dueReminderThisMonth()/
// currentMonthLabel() for the month-dedup logic that makes "at most
// once per calendar month" hold without a cron schedule finer than
// "once a day."
//
// Facts only (Step 18C.4): the email states the ledger's own recorded
// total monthly rent, the due day the roommate themselves entered at
// opt-in, and a link to the shared ledger -- never "you owe," never
// "you're late," never what the roommate should do about either.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
//
// Deploy with verify_jwt: false, same as send-soi-reminders.

import postgres from 'npm:postgres@3';
import { dueReminderThisMonth, currentMonthLabel } from '../_shared/roommate_ledger.mjs';

interface OptinRow {
  id: string;
  ledger_id: string;
  roommate_name: string;
  reminder_email: string;
  rent_due_day: number;
  last_reminder_sent_for_month: string | null;
  unsubscribe_token: string;
  ledger_title: string;
  total_monthly_rent: string | null;
  ledger_token: string;
}

async function sendOne(apiKey: string, from: string, to: string, subject: string, text: string): Promise<boolean> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to, subject, text }),
  });
  if (!res.ok) {
    console.error(`Resend send failed for recipient (status ${res.status}):`, await res.text());
    return false;
  }
  return true;
}

function buildEmail(opts: {
  ledgerTitle: string;
  totalMonthlyRent: string | null;
  rentDueDay: number;
  ledgerUrl: string;
  unsubscribeUrl: string;
  mailingAddress: string;
}): { subject: string; text: string } {
  const rentLine = opts.totalMonthlyRent
    ? `The total monthly rent recorded for this ledger is $${Number(opts.totalMonthlyRent).toFixed(2)}, due around day ${opts.rentDueDay} of the month, per what was entered when this reminder was set up.`
    : `Rent for this ledger is due around day ${opts.rentDueDay} of the month, per what was entered when this reminder was set up.`;

  const subject = `Rent reminder for "${opts.ledgerTitle}"`;
  const text = `Hi,

This is a factual reminder about a shared rent ledger, not legal advice.

${rentLine}

View the shared ledger, including who has recorded paying what and the current running balances: ${opts.ledgerUrl}

Unsubscribe from these reminders: ${opts.unsubscribeUrl}

-- Groundtruth

${opts.mailingAddress}`;
  return { subject, text };
}

Deno.serve(async req => {
  const cronSecret = Deno.env.get('ROOMMATE_RENT_REMINDER_CRON_SECRET');
  if (!cronSecret || req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Not authorized' }), { status: 401 });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  const unsubscribeBaseUrl = Deno.env.get('ROOMMATE_RENT_REMINDER_UNSUBSCRIBE_BASE_URL');
  const ledgerBaseUrl = Deno.env.get('ROOMMATE_LEDGER_VIEW_BASE_URL');
  if (!resendApiKey || !resendFrom || !mailingAddress || !unsubscribeBaseUrl || !ledgerBaseUrl) {
    console.error('send-rent-reminders: one or more required secrets are not configured');
    return new Response(JSON.stringify({ error: 'Not configured' }), { status: 500 });
  }

  const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!);
  let rows: OptinRow[];
  try {
    rows = await sql<OptinRow[]>`
      select o.id, o.ledger_id, o.roommate_name, o.reminder_email, o.rent_due_day,
             o.last_reminder_sent_for_month, o.unsubscribe_token,
             l.title as ledger_title, l.total_monthly_rent::text as total_monthly_rent, l.token as ledger_token
      from public.roommate_rent_reminder_optins o
      join public.roommate_ledgers l on l.id = o.ledger_id
      where o.unsubscribed_at is null
      limit 1000
    `;
  } catch (err) {
    console.error('Failed to query candidates:', err);
    await sql.end();
    return new Response(JSON.stringify({ error: 'Database error' }), { status: 500 });
  }

  const now = new Date();
  const monthLabel = currentMonthLabel(now);
  let sent = 0;
  const failed: string[] = [];
  const skipped = { notDueYet: 0 };

  for (const row of rows) {
    if (!dueReminderThisMonth(now, row.rent_due_day, row.last_reminder_sent_for_month)) {
      skipped.notDueYet++;
      continue;
    }

    const ledgerUrl = `${ledgerBaseUrl}?token=${row.ledger_token}`;
    const unsubscribeUrl = `${unsubscribeBaseUrl}?token=${row.unsubscribe_token}`;
    const { subject, text } = buildEmail({
      ledgerTitle: row.ledger_title,
      totalMonthlyRent: row.total_monthly_rent,
      rentDueDay: row.rent_due_day,
      ledgerUrl,
      unsubscribeUrl,
      mailingAddress,
    });

    const ok = await sendOne(resendApiKey, resendFrom, row.reminder_email, subject, text);
    if (!ok) {
      failed.push(row.id);
      continue;
    }
    try {
      await sql`update public.roommate_rent_reminder_optins set last_reminder_sent_for_month = ${monthLabel} where id = ${row.id}`;
      sent++;
    } catch (err) {
      // Sent but failed to record -- logged loudly rather than
      // silently risking a duplicate send this same month, same
      // discipline send-soi-reminders' identical comment describes.
      console.error(`Sent to ${row.id} but failed to mark ${monthLabel} as sent:`, err);
      failed.push(row.id);
    }
  }
  await sql.end();

  return new Response(JSON.stringify({ attempted: rows.length, sent, failed, skipped }), {
    headers: { 'Content-Type': 'application/json' },
  });
});

// Scheduling: same as send-soi-reminders -- nothing calls this
// automatically. Supabase dashboard -> this project -> Edge Functions
// -> Cron (or any external scheduler that can send an HTTP request),
// pointed at this function's URL, once a day, with header
// `X-Cron-Secret: <ROOMMATE_RENT_REMINDER_CRON_SECRET>`. A run with
// nothing due this month is a harmless no-op.
