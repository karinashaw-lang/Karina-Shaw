// MVP_BUILD_PLAN.md Step 18B: "Expiry radar." Sends up to three
// opt-in reminder emails -- ~60 days before the tracked date, ~30
// days before it, ~7 days before it -- to every row in
// public.expiry_radar_optins that's due for one and hasn't
// unsubscribed. Follows send-soi-reminders/index.ts's own pattern
// exactly (read its header first, and send-review-requests/index.ts's
// before that): same no-public-access, cron-secret-gated shape
// (verify_jwt: false, an X-Cron-Secret header takes the place of a
// session -- there is none here, same as those functions), same
// "mark the row sent before moving on, log loudly rather than risk a
// duplicate send" discipline, same four CAN-SPAM-relevant secrets by
// name send-soi-reminders already established -- RESEND_API_KEY /
// RESEND_FROM_ADDRESS (the email provider), OWNER_MAILING_ADDRESS (15
// U.S.C. SS 7704 requires a real physical postal address in every
// commercial email; this function refuses to send anything until it
// has one, same as send-soi-reminders/send-review-requests), and its
// own unsubscribe-link base URL -- reused by the same RESEND_*/
// OWNER_MAILING_ADDRESS names rather than inventing new secrets for
// the same purpose, plus its own EXPIRY_RADAR_CRON_SECRET (who may
// trigger this one specifically -- a separate secret from
// SOI_REMINDER_CRON_SECRET/DRIFT_ALERT_CRON_SECRET because it's a
// separate scheduled job that should be revocable on its own).
//
// Facts only, per MVP_BUILD_PLAN.md's "inform, never advise": the
// actual email text (expiry_radar.mjs's buildExpiryReminderEmail)
// states which date, on which saved document, is approaching, and
// says plainly it's the date the user themselves entered and that
// it's not independently verified -- never what to do about it, e.g.
// never telling the reader to renew a lease or pay off a loan. The
// per-(document_id, field_id) list of which dates qualify at all is
// reused from expiry_radar.mjs's EXPIRY_LIKE_DATE_FIELDS, not
// re-derived here.
//
// "~60/30/7 days before" are read loosely, the same way
// send-soi-reminders' own "~60/~14 days before" is: this function is
// meant to run once a day (see the cron note at the bottom), so a
// row's Nth reminder fires the first time this function runs on or
// after (target_date - N days), not at a precise instant.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
// Logic was traced by hand against Resend's documented API shape and
// a direct Postgres query against this project's own schema (the new
// supabase/migrations/20261201000000_expiry_radar_optins.sql table,
// itself not applied to any project from this sandbox either), not
// run against a live database or a live Resend account.
//
// Deploy with verify_jwt: false, same as send-soi-reminders.

import postgres from 'npm:postgres@3';
import { computeExpiryReminderDates, buildExpiryReminderEmail, labelForExpiryField } from '../_shared/expiry_radar.mjs';

interface OptinRow {
  id: string;
  document_id: string;
  field_id: string;
  target_date: string;
  reminder_email: string;
  reminder_60_sent_at: string | null;
  reminder_30_sent_at: string | null;
  reminder_7_sent_at: string | null;
  unsubscribe_token: string;
  title: string;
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

// Which, if any, of the three reminders this row is due for right
// now. Checked nearest-to-due first, same as send-soi-reminders'
// dueReminderKind: a row created only 10 days before its target date
// correctly skips straight to the 7-day reminder rather than ever
// back-filling a reminder whose window has already passed.
function dueReminderKind(row: OptinRow, now: Date): 'sixtyDay' | 'thirtyDay' | 'sevenDay' | null {
  const { targetDate, reminder60Date, reminder30Date, reminder7Date, status } = computeExpiryReminderDates(row.target_date);
  if (status !== 'ok' || !targetDate || !reminder60Date || !reminder30Date || !reminder7Date) return null;
  if (now.getTime() >= targetDate.getTime()) return null; // past due -- nothing left to remind about
  if (!row.reminder_7_sent_at && now.getTime() >= reminder7Date.getTime()) return 'sevenDay';
  if (!row.reminder_30_sent_at && now.getTime() >= reminder30Date.getTime()) return 'thirtyDay';
  if (!row.reminder_60_sent_at && now.getTime() >= reminder60Date.getTime()) return 'sixtyDay';
  return null;
}

Deno.serve(async req => {
  const cronSecret = Deno.env.get('EXPIRY_RADAR_CRON_SECRET');
  if (!cronSecret || req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Not authorized' }), { status: 401 });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  const unsubscribeBaseUrl = Deno.env.get('EXPIRY_RADAR_UNSUBSCRIBE_BASE_URL');
  if (!resendApiKey || !resendFrom || !mailingAddress || !unsubscribeBaseUrl) {
    console.error('send-expiry-reminders: one or more required secrets are not configured');
    return new Response(JSON.stringify({ error: 'Not configured' }), { status: 500 });
  }

  const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!);
  let rows: OptinRow[];
  try {
    rows = await sql<OptinRow[]>`
      select e.id, e.document_id, e.field_id, e.target_date::text, e.reminder_email,
             e.reminder_60_sent_at, e.reminder_30_sent_at, e.reminder_7_sent_at, e.unsubscribe_token,
             a.title
      from public.expiry_radar_optins e
      join public.agreements a on a.id = e.agreement_id
      where e.unsubscribed_at is null
        and (e.reminder_60_sent_at is null or e.reminder_30_sent_at is null or e.reminder_7_sent_at is null)
      limit 1000
    `;
  } catch (err) {
    console.error('Failed to query candidates:', err);
    await sql.end();
    return new Response(JSON.stringify({ error: 'Database error' }), { status: 500 });
  }

  const now = new Date();
  let sent = 0;
  const failed: string[] = [];
  const skipped = { notDueYet: 0 };

  for (const row of rows) {
    const kind = dueReminderKind(row, now);
    if (!kind) {
      skipped.notDueYet++;
      continue;
    }
    const { targetDate } = computeExpiryReminderDates(row.target_date);
    if (!targetDate) { // can't happen given dueReminderKind already checked, but keeps TS and this loop honest
      failed.push(row.id);
      continue;
    }
    const label = labelForExpiryField(row.document_id, row.field_id);
    const unsubscribeUrl = `${unsubscribeBaseUrl}?token=${row.unsubscribe_token}`;
    const { subject, text } = buildExpiryReminderEmail({ kind, title: row.title, label, targetDate, unsubscribeUrl });
    const fullText = `${text}\n\n${mailingAddress}`;

    const ok = await sendOne(resendApiKey, resendFrom, row.reminder_email, subject, fullText);
    if (!ok) {
      failed.push(row.id);
      continue;
    }
    try {
      // Three explicit statements, not a dynamic column name -- same
      // concrete-column convention every other edge function's SQL in
      // this project already follows (e.g. send-soi-reminders' own
      // `set reminder_60_sent_at = now()`), rather than relying on
      // this driver's identifier-escaping for a value built from a
      // string.
      if (kind === 'sixtyDay') {
        await sql`update public.expiry_radar_optins set reminder_60_sent_at = now() where id = ${row.id}`;
      } else if (kind === 'thirtyDay') {
        await sql`update public.expiry_radar_optins set reminder_30_sent_at = now() where id = ${row.id}`;
      } else {
        await sql`update public.expiry_radar_optins set reminder_7_sent_at = now() where id = ${row.id}`;
      }
      sent++;
    } catch (err) {
      // Sent but failed to record -- logged loudly rather than
      // silently risking a duplicate send on the next run (same
      // discipline as send-soi-reminders' identical comment).
      console.error(`Sent to ${row.id} but failed to mark ${kind} as sent:`, err);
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
// `X-Cron-Secret: <EXPIRY_RADAR_CRON_SECRET>`. A run with nothing due
// is a harmless no-op.
