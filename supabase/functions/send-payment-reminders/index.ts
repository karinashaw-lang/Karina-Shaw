// MVP_BUILD_PLAN.md Step 18A.3: "Optional polite reminders to the
// payer... a system message so the lender isn't the bad guy.
// Transactional, unsubscribe honored, never advice about missed
// payments." Sends one reminder email per installment, a few days
// before it's due, to every payment_schedule_items row that's due
// for one on a tracker that opted in and hasn't unsubscribed.
//
// Modeled closely on send-soi-reminders/index.ts -- same shape, same
// discipline, for the same reasons (read that function's header
// first): no public access (verify_jwt: false, a X-Cron-Secret header
// takes the place of a session, since there is no session here at
// all), mark-sent-only-after-a-successful-send so a failed send is
// retried on the next run rather than silently dropped, and gated on
// the SAME four CAN-SPAM-relevant secrets send-review-requests/
// send-drift-alerts already established -- RESEND_API_KEY/
// RESEND_FROM_ADDRESS (the email provider), OWNER_REPLY_TO_EMAIL,
// OWNER_MAILING_ADDRESS (15 U.S.C. SS 7704's physical-address
// requirement) -- reused by the same names rather than inventing new
// secrets for the same purpose, plus this function's own
// PAYMENT_REMINDER_CRON_SECRET (a separate, independently revocable
// trigger secret, same reasoning as DRIFT_ALERT_CRON_SECRET/
// SOI_REMINDER_CRON_SECRET) and PAYMENT_REMINDER_UNSUBSCRIBE_BASE_URL
// (same reasoning as SOI_REMINDER_UNSUBSCRIBE_BASE_URL -- the payer
// has no session, so the link in the email IS their only way back in).
//
// All of the actual reminder-window math and email copy lives in
// ../_shared/payment_tracker.mjs (summarizeSchedule(),
// buildPaymentReminderEmail(), PAYMENT_REMINDER_OFFSET_DAYS) -- this
// file is only the cron-gated send loop around it, same split
// soi_reminder.mjs/send-soi-reminders already draws.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
// Logic was traced by hand against Resend's documented API shape and
// a direct Postgres query against this project's own schema (the new
// supabase/migrations/20261130000002_payment_trackers.sql tables,
// itself not applied to any project from this sandbox either), not
// run against a live database or a live Resend account.
// tests/payments/payment_tracker.js is the real, executable proof for
// the pure logic this function calls into.
//
// Deploy with verify_jwt: false, same as send-soi-reminders.

import postgres from 'npm:postgres@3';
import { PAYMENT_REMINDER_OFFSET_DAYS, buildPaymentReminderEmail } from '../_shared/payment_tracker.mjs';

interface DueItemRow {
  item_id: string;
  tracker_id: string;
  installment_number: number;
  amount_cents: number;
  due_date: string;
  document_id: string;
  payer_name: string;
  payer_email: string;
  unsubscribe_token: string;
  total_count: number;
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

Deno.serve(async req => {
  const cronSecret = Deno.env.get('PAYMENT_REMINDER_CRON_SECRET');
  if (!cronSecret || req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Not authorized' }), { status: 401 });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const replyTo = Deno.env.get('OWNER_REPLY_TO_EMAIL');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  const unsubscribeBaseUrl = Deno.env.get('PAYMENT_REMINDER_UNSUBSCRIBE_BASE_URL');
  if (!resendApiKey || !resendFrom || !replyTo || !mailingAddress || !unsubscribeBaseUrl) {
    console.error('send-payment-reminders: one or more required secrets are not configured');
    return new Response(JSON.stringify({ error: 'Not configured' }), { status: 500 });
  }

  const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!);
  let rows: DueItemRow[];
  try {
    // One row per unpaid, not-yet-reminded installment, on a tracker
    // that opted in and hasn't unsubscribed -- the window check
    // itself (due within PAYMENT_REMINDER_OFFSET_DAYS) happens in
    // this query, in Postgres, so a run finds only what's actually
    // due; total_count is a correlated count of every installment on
    // the same tracker, for the email's "payment N of total_count"
    // wording.
    rows = await sql<DueItemRow[]>`
      select
        i.id as item_id,
        i.tracker_id,
        i.installment_number,
        i.amount_cents,
        i.due_date::text,
        t.document_id,
        t.payer_name,
        t.payer_email,
        t.unsubscribe_token,
        (select count(*) from public.payment_schedule_items i2 where i2.tracker_id = t.id) as total_count
      from public.payment_schedule_items i
      join public.payment_trackers t on t.id = i.tracker_id
      where i.paid = false
        and i.reminder_sent_at is null
        and t.reminders_opted_in = true
        and t.unsubscribed_at is null
        and i.due_date <= (current_date + ${PAYMENT_REMINDER_OFFSET_DAYS}::int)
      limit 1000
    `;
  } catch (err) {
    console.error('Failed to query candidates:', err);
    await sql.end();
    return new Response(JSON.stringify({ error: 'Database error' }), { status: 500 });
  }

  let sent = 0;
  const failed: string[] = [];

  for (const row of rows) {
    const unsubscribeUrl = `${unsubscribeBaseUrl}?token=${row.unsubscribe_token}`;
    const { subject, text } = buildPaymentReminderEmail({
      installmentNumber: row.installment_number,
      totalCount: Number(row.total_count),
      documentId: row.document_id,
      payerName: row.payer_name,
      amountCents: row.amount_cents,
      dueDate: new Date(row.due_date),
      unsubscribeUrl,
    });
    const fullText = `${text}\n\nQuestions or feedback instead? Just reply to this email -- ${replyTo}.\n\n${mailingAddress}`;

    const ok = await sendOne(resendApiKey, resendFrom, row.payer_email, subject, fullText);
    if (!ok) {
      failed.push(row.item_id);
      continue;
    }
    try {
      await sql`update public.payment_schedule_items set reminder_sent_at = now() where id = ${row.item_id}`;
      sent++;
    } catch (err) {
      // Sent but failed to record -- logged loudly rather than
      // silently risking a duplicate send next run, same discipline
      // as send-soi-reminders' identical comment.
      console.error(`Sent reminder for ${row.item_id} but failed to mark it sent:`, err);
      failed.push(row.item_id);
    }
  }
  await sql.end();

  return new Response(JSON.stringify({ attempted: rows.length, sent, failed }), {
    headers: { 'Content-Type': 'application/json' },
  });
});

// Scheduling: same as send-soi-reminders -- nothing calls this
// automatically. Supabase dashboard -> this project -> Edge Functions
// -> Cron (or any external scheduler that can send an HTTP request),
// pointed at this function's URL, once a day, with header
// `X-Cron-Secret: <PAYMENT_REMINDER_CRON_SECRET>`. A run with nothing
// due is a harmless no-op.
