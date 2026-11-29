// Phase 7.5: "share a document by expiring link... signer view."
// The signer has no Supabase session at all -- there's no account to
// sign in to, by design, since requiring one would defeat the point of
// a share link. verify_jwt is turned off for this function (see the
// deploy call in DECISIONS.md); the token in the URL itself is the only
// credential, checked here in code against the live project with the
// service role key, which is exactly why document_shares/
// document_signatures have no anon-facing RLS policy at all (Phase 7.5's
// migration comments) -- a direct table read was never the intended
// path in.
//
// MVP_BUILD_PLAN.md Step 17: also emails the share's OWNER (never the
// recipient -- the recipient has no account to email even if this
// wanted to) the first time this link is opened, never on a repeat
// open ("repeat views don't spam"). Dedup is an atomic claim of the
// new document_shares.first_viewed_at column (see that column's own
// migration, 20261130000001_document_shares_first_viewed_at.sql, for
// why the claim happens before the send attempt, not after) -- a
// request that loses the claim race, or finds the column already set,
// sends nothing and still serves the recipient's view normally either
// way. The notification send is best-effort and never blocks or fails
// the recipient's view: a missing secret or a failed Resend call is
// logged (console.error) and swallowed, exactly like a repeat view --
// the person opening a shared document has no reason to see, or be
// slowed by, this project's own email plumbing. Same four
// RESEND_API_KEY/RESEND_FROM_ADDRESS/OWNER_REPLY_TO_EMAIL/
// OWNER_MAILING_ADDRESS secrets send-review-requests established,
// reused by the same names rather than invented again; email copy
// itself lives in ../_shared/share_notify.mjs.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project (see DECISIONS.md).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';
import { buildShareViewedEmail, claimFirstView } from '../_shared/share_notify.mjs';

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

// Best-effort only -- every caller swallows whatever this throws or
// returns, rather than let the owner-notification path affect the
// recipient's view in any way. Four secrets missing just means no
// notification this time, same CAN-SPAM-driven gate
// send-review-requests established, reused by name.
async function notifyOwnerOfFirstView(admin: ReturnType<typeof createClient>, share: { owner_id: string; title: string }): Promise<void> {
  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const replyTo = Deno.env.get('OWNER_REPLY_TO_EMAIL');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  if (!resendApiKey || !resendFrom || !replyTo || !mailingAddress) {
    console.error('share-view: owner notification secrets are not configured; skipping first-view email');
    return;
  }

  const { data: userData, error: userErr } = await admin.auth.admin.getUserById(share.owner_id);
  if (userErr || !userData?.user?.email) {
    console.error(`share-view: could not resolve owner email for owner ${share.owner_id}:`, userErr);
    return;
  }

  const { subject, text } = buildShareViewedEmail({
    title: share.title,
    viewedAt: new Date().toISOString(),
    replyTo,
    mailingAddress,
  });
  await sendOne(resendApiKey, resendFrom, userData.user.email, subject, text);
}

Deno.serve(async req => {
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) {
    return new Response(JSON.stringify({ error: 'Missing token' }), { status: 400 });
  }

  // Phase 9.4: 60 requests/min per caller IP. Generous -- this is a
  // page a real signer may reload or poll a few times, not a login
  // form -- but still bounds a script hammering the endpoint.
  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'share-view'), 60);
  if (!allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests. Please wait a moment and try again.' }), { status: 429 });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: share, error: shareErr } = await admin
    .from('document_shares')
    .select('id, owner_id, document_id, title, answers, clause_snapshots, schema_version, corpus_version, expires_at, created_at, first_viewed_at')
    .eq('token', token)
    .maybeSingle();

  if (shareErr || !share) {
    return new Response(JSON.stringify({ error: 'This link is invalid.' }), { status: 404 });
  }

  // Step 17: claim the first-view slot ATOMICALLY, before attempting
  // any notification send -- claimFirstView()'s `is('first_viewed_at',
  // null)` makes the underlying update a no-op (0 rows, nothing
  // returned) for every request except the one genuinely first one,
  // including two near-simultaneous opens of a brand-new link racing
  // each other. See that function's own comment, and the column's
  // migration, for why this order (claim first, send second), not
  // "send first, mark after" like the cron-driven email functions.
  if (!share.first_viewed_at) {
    const claimed = await claimFirstView(admin, share.id);

    if (claimed) {
      try {
        await notifyOwnerOfFirstView(admin, { owner_id: share.owner_id, title: share.title });
      } catch (err) {
        // Logged loudly, never retried, never surfaced to the
        // recipient -- the view below proceeds regardless. A send
        // that fails here is a missed notification, not a blocked
        // view and not a reason to un-claim first_viewed_at (that
        // would risk a duplicate on the next open instead).
        console.error(`share-view: failed to send first-view notification for share ${share.id}:`, err);
      }
    }
  }

  const expired = new Date(share.expires_at).getTime() < Date.now();

  const { data: signature } = await admin
    .from('document_signatures')
    .select('signer_name, signature_type, signature_data, signed_at')
    .eq('share_id', share.id)
    .maybeSingle();

  return new Response(
    JSON.stringify({
      documentId: share.document_id,
      title: share.title,
      answers: share.answers,
      clauseSnapshots: share.clause_snapshots,
      expiresAt: share.expires_at,
      expired,
      signature: signature || null,
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
});
