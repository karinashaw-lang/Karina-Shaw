// MVP_BUILD_PLAN.md Step 16: Statement of Information reminder.
// Sends the two opt-in reminder emails -- one ~60 days before the
// computed initial-filing due date, one ~14 days before -- to every
// row in public.soi_reminder_optins that's due for one and hasn't
// unsubscribed. Follows send-review-requests/index.ts's own pattern
// exactly (read its header first): same no-public-access, cron-secret-
// gated shape (verify_jwt: false, a X-Cron-Secret header takes the
// place of a session -- there is none here, same as that function),
// same "mark the row sent before moving on, log loudly rather than
// risk a duplicate send" discipline, same five-owner-secret gate
// (Resend credentials + CAN-SPAM mailing address + a cron secret),
// because this is also a commercial email under the same federal
// rules send-review-requests' header already explains.
//
// Facts only, per MVP_BUILD_PLAN.md's "inform, never advise": the
// actual email text (soi_reminder.mjs's buildSoiReminderEmail) states
// what the Statement of Information is, the computed due date, where
// it's filed (the official bizfileOnline.sos.ca.gov link), and the
// sourced $250 late-filing penalty with its own check date -- never
// "you should file now." The due-date rule itself is reused from this
// corpus's own already-verified research, not re-derived here -- see
// soi_reminder.mjs's header for exactly which clause/citation each
// fact comes from.
//
// "~60 days before" / "~14 days before" are read loosely, the same
// way send-review-requests' own "14 days after" is: this function is
// meant to run once a day (see the cron note at the bottom), so a
// row's 60-day reminder fires the first time this function runs on or
// after (dueDate - 60 days), not at a precise instant -- there is no
// requirement, in the build plan or anywhere else in this project, for
// sub-day timing on an informational reminder.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
// Logic was traced by hand against Resend's documented API shape and
// a direct Postgres query against this project's own schema (the new
// supabase/migrations/20261130000000_soi_reminder_optins.sql table,
// itself not applied to any project from this sandbox either), not
// run against a live database or a live Resend account.
//
// Deploy with verify_jwt: false, same as send-review-requests.

import postgres from 'npm:postgres@3';
import { computeSoiReminderDates, buildSoiReminderEmail } from '../_shared/soi_reminder.mjs';

interface OptinRow {
  id: string;
  entity_type: 'llc' | 'corporation';
  formation_date: string;
  reminder_email: string;
  reminder_60_sent_at: string | null;
  reminder_14_sent_at: string | null;
  unsubscribe_token: string;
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

// Which, if any, of the two reminders this row is due for right now --
// a row can be due for at most one per run (the 60-day and 14-day
// windows for a 90-day due date never overlap), but a row that was
// never sent its 60-day reminder (e.g. created only 20 days before the
// due date) correctly skips straight to the 14-day one rather than
// ever back-filling a reminder whose window has already passed.
function dueReminderKind(row: OptinRow, now: Date): 'sixtyDay' | 'fourteenDay' | null {
  const { dueDate, reminder60Date, reminder14Date, status } = computeSoiReminderDates(row.formation_date, row.entity_type);
  if (status !== 'ok' || !dueDate || !reminder60Date || !reminder14Date) return null;
  if (now.getTime() >= dueDate.getTime()) return null; // past due -- nothing left to remind about
  if (!row.reminder_14_sent_at && now.getTime() >= reminder14Date.getTime()) return 'fourteenDay';
  if (!row.reminder_60_sent_at && now.getTime() >= reminder60Date.getTime()) return 'sixtyDay';
  return null;
}

Deno.serve(async req => {
  const cronSecret = Deno.env.get('SOI_REMINDER_CRON_SECRET');
  if (!cronSecret || req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Not authorized' }), { status: 401 });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  const unsubscribeBaseUrl = Deno.env.get('SOI_REMINDER_UNSUBSCRIBE_BASE_URL');
  if (!resendApiKey || !resendFrom || !mailingAddress || !unsubscribeBaseUrl) {
    console.error('send-soi-reminders: one or more required secrets are not configured');
    return new Response(JSON.stringify({ error: 'Not configured' }), { status: 500 });
  }

  const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!);
  let rows: OptinRow[];
  try {
    rows = await sql<OptinRow[]>`
      select id, entity_type, formation_date::text, reminder_email, reminder_60_sent_at, reminder_14_sent_at, unsubscribe_token
      from public.soi_reminder_optins
      where unsubscribed_at is null
        and (reminder_14_sent_at is null or reminder_60_sent_at is null)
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
    const { dueDate } = computeSoiReminderDates(row.formation_date, row.entity_type);
    if (!dueDate) { // can't happen given dueReminderKind already checked, but keeps TS and this loop honest
      failed.push(row.id);
      continue;
    }
    const unsubscribeUrl = `${unsubscribeBaseUrl}?token=${row.unsubscribe_token}`;
    const { subject, text } = buildSoiReminderEmail({ kind, entityType: row.entity_type, dueDate, unsubscribeUrl });
    const fullText = `${text}\n\n${mailingAddress}`;

    const ok = await sendOne(resendApiKey, resendFrom, row.reminder_email, subject, fullText);
    if (!ok) {
      failed.push(row.id);
      continue;
    }
    try {
      // Two explicit statements, not a dynamic column name -- same
      // concrete-column convention every other edge function's SQL in
      // this project already follows (e.g. send-review-requests'
      // `set review_requested_at = now()`), rather than relying on
      // this driver's identifier-escaping for a value built from a
      // string.
      if (kind === 'sixtyDay') {
        await sql`update public.soi_reminder_optins set reminder_60_sent_at = now() where id = ${row.id}`;
      } else {
        await sql`update public.soi_reminder_optins set reminder_14_sent_at = now() where id = ${row.id}`;
      }
      sent++;
    } catch (err) {
      // Sent but failed to record -- logged loudly rather than
      // silently risking a duplicate send on the next run (same
      // discipline as send-review-requests' identical comment).
      console.error(`Sent to ${row.id} but failed to mark ${kind} as sent:`, err);
      failed.push(row.id);
    }
  }
  await sql.end();

  return new Response(JSON.stringify({ attempted: rows.length, sent, failed, skipped }), {
    headers: { 'Content-Type': 'application/json' },
  });
});

// Scheduling: same as send-review-requests -- nothing calls this
// automatically. Supabase dashboard -> this project -> Edge Functions
// -> Cron (or any external scheduler that can send an HTTP request),
// pointed at this function's URL, once a day, with header
// `X-Cron-Secret: <SOI_REMINDER_CRON_SECRET>`. A run with nothing due
// is a harmless no-op.
