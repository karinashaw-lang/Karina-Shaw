// MVP Step 12.1: "Drift detection -> email via edge function for
// opted-in users... Facts only." This is the server-side half of the
// drift mechanic -- the client-side half (detecting drift, showing a
// diff, one-click regenerate) already fully exists in app.js
// (detectDrift()/renderDriftBanner()/regenerateLibraryEntry()) and
// needed no changes here. What that half can't do on its own is tell
// someone their saved document changed if they never reopen the app;
// this function is what closes that gap, for the subset of users who
// asked for it (public.agreements.drift_alert_opted_in, set from the
// account/library UI -- there's no separate token/unsubscribe-link
// system, since this already requires sign-in: "unsubscribing" is
// just unchecking that same box again).
//
// Modeled closely on supabase/functions/send-review-requests/index.ts
// -- same shape, same discipline, for the same reasons:
//
// Not reachable by any end user: meant to be invoked by a scheduler
// the OWNER sets up (Supabase's own dashboard Cron UI, or any external
// cron service that can send an HTTP request with a header) --
// verify_jwt is off because there is no user session here at all, but
// the X-Cron-Secret check below takes its place.
//
// Gated on the SAME four CAN-SPAM-relevant secrets send-review-requests
// already established -- RESEND_API_KEY / RESEND_FROM_ADDRESS (the
// email provider), OWNER_REPLY_TO_EMAIL, OWNER_MAILING_ADDRESS (15
// U.S.C. SS 7704 requires a real physical postal address in every
// commercial email; this function refuses to send anything until it
// has one, same as send-review-requests) -- reused by the same names
// rather than inventing new secrets for the same purpose, plus its own
// DRIFT_ALERT_CRON_SECRET (who may trigger this one specifically; a
// separate secret from REVIEW_EMAIL_CRON_SECRET because it's a
// separate scheduled job that should be revocable on its own).
//
// Compares each opted-in agreement's own clause_snapshot (a COMPACT
// {id, checkedDate, status}[] -- see supabase/schema.sql's comment on
// that column) against the SAME live launch-set clause bundle
// release-document already renders from
// (../release-document/data/launch_set_clauses.json, imported the
// same cross-function relative way release-document itself imports
// ../_shared/document_engine.mjs -- this project's own established
// convention for sharing code between edge functions), via the pure
// comparison logic in ../_shared/drift_detection.mjs. States only
// which clause(s) changed and points to the account page to review
// them -- the email never tells anyone to update anything, since what
// to do about a changed clause is exactly the kind of judgment call
// "inform, never advise" keeps this project out of making.
//
// Deduped on a hash of the drift itself (not of the stored snapshot),
// stored back as last_drift_alert_hash: the same still-unresolved
// drift is never re-sent on a later run, but a genuinely new,
// different change after an earlier alert still gets its own email --
// see ../_shared/drift_detection.mjs's own comment on why the hash is
// computed that way.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md and
// send-review-requests/index.ts's own header comment. Logic was traced
// by hand against this project's own schema (supabase/schema.sql,
// supabase/migrations/) and against Resend's documented API shape
// (already proven out by send-review-requests), not run against a
// live database or a live Resend account. tests/drift/drift_hash.js
// is the real, executable proof for the one piece of this that's pure
// logic with no external dependency: the drift-comparison and hash
// functions in ../_shared/drift_detection.mjs.

import postgres from 'npm:postgres@3';
import { computeClauseDrift, driftHash } from '../_shared/drift_detection.mjs';
import launchSetClauses from '../release-document/data/launch_set_clauses.json' with { type: 'json' };

interface AgreementRow {
  id: string;
  user_id: string;
  title: string;
  clause_snapshot: Array<{ id: string; checkedDate: string | null; status: string | null }>;
  last_drift_alert_hash: string | null;
  email: string;
}

function buildEmail(replyTo: string, mailingAddress: string, title: string, changes: ReturnType<typeof computeClauseDrift>) {
  const subject = `A clause in "${title}" has changed`;
  const lines = changes.map(c => {
    if (c.removed) return `- A clause this document used ("${c.id}") is no longer in Groundtruth's library.`;
    const parts: string[] = [];
    if (c.oldStatus !== c.newStatus) parts.push(`status: ${c.oldStatus || 'none'} -> ${c.newStatus || 'none'}`);
    if (c.oldCheckedDate !== c.newCheckedDate) parts.push(`checked date: ${c.oldCheckedDate || 'none'} -> ${c.newCheckedDate || 'none'}`);
    return `- ${c.title} (${parts.join(', ')})`;
  });
  const plural = changes.length === 1 ? 'clause' : 'clauses';
  const text = `Hi,

${changes.length} ${plural} used in "${title}" ${changes.length === 1 ? 'has' : 'have'} changed since you generated it:

${lines.join('\n')}

See your account to review what changed and regenerate with your answers kept, if you choose to.

You're getting this because you turned on law-change email alerts for this document. You can turn them off any time from the same place.

Questions or feedback instead? Just reply to this email -- ${replyTo}.

-- Groundtruth

${mailingAddress}`;
  return { subject, text };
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
  const cronSecret = Deno.env.get('DRIFT_ALERT_CRON_SECRET');
  if (!cronSecret || req.headers.get('x-cron-secret') !== cronSecret) {
    return new Response(JSON.stringify({ error: 'Not authorized' }), { status: 401 });
  }

  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const replyTo = Deno.env.get('OWNER_REPLY_TO_EMAIL');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  if (!resendApiKey || !resendFrom || !replyTo || !mailingAddress) {
    console.error('send-drift-alerts: one or more required secrets are not configured');
    return new Response(JSON.stringify({ error: 'Not configured' }), { status: 500 });
  }

  const liveClauses = (launchSetClauses as { clauses: Array<Record<string, unknown>> }).clauses;

  const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!);
  let candidates: AgreementRow[];
  try {
    candidates = await sql<AgreementRow[]>`
      select a.id, a.user_id, a.title, a.clause_snapshot, a.last_drift_alert_hash, u.email
      from public.agreements a
      join auth.users u on u.id = a.user_id
      where a.drift_alert_opted_in = true
        and jsonb_array_length(a.clause_snapshot) > 0
      limit 1000
    `;
  } catch (err) {
    console.error('Failed to query candidates:', err);
    await sql.end();
    return new Response(JSON.stringify({ error: 'Database error' }), { status: 500 });
  }

  let sent = 0;
  let skippedAlreadyAlerted = 0;
  let skippedNoDrift = 0;
  const failed: string[] = [];

  for (const candidate of candidates) {
    const changes = computeClauseDrift(candidate.clause_snapshot, liveClauses);
    if (changes.length === 0) {
      skippedNoDrift++;
      continue;
    }

    const hash = driftHash(changes);
    if (hash === candidate.last_drift_alert_hash) {
      // Same drift already alerted on -- never re-send for it. A
      // further, different change later would produce a different
      // hash and would be sent.
      skippedAlreadyAlerted++;
      continue;
    }

    if (!candidate.email) {
      failed.push(candidate.id);
      continue;
    }

    const { subject, text } = buildEmail(replyTo, mailingAddress, candidate.title, changes);
    const ok = await sendOne(resendApiKey, resendFrom, candidate.email, subject, text);
    if (!ok) {
      failed.push(candidate.id);
      continue;
    }
    try {
      await sql`update public.agreements set last_drift_alert_hash = ${hash} where id = ${candidate.id}`;
      sent++;
    } catch (err) {
      // Sent but failed to record -- logged loudly rather than
      // silently risking a duplicate send next run, same discipline
      // send-review-requests uses for its own review_requested_at write.
      console.error(`Sent drift alert for ${candidate.id} but failed to record last_drift_alert_hash:`, err);
      failed.push(candidate.id);
    }
  }
  await sql.end();

  return new Response(
    JSON.stringify({ attempted: candidates.length, sent, skippedNoDrift, skippedAlreadyAlerted, failed }),
    { headers: { 'Content-Type': 'application/json' } }
  );
});
