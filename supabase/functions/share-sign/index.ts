// Phase 7.5: records exactly one signature per share. Same no-session,
// token-only trust model as share-view (see its header). A share that
// already has a signature is rejected rather than overwritten -- a
// signing record that could be silently replaced wouldn't be one.
//
// MVP_BUILD_PLAN.md Step 17: also emails the share's OWNER (never the
// signer) once the signature insert below actually succeeds. No
// separate dedup column is needed the way share-view needs
// first_viewed_at: the existing-signature check just above the insert
// already means this code path is reached at most once per share_id,
// ever, so every email this sends is already, by construction, the
// one and only "signed" notification for that link. Best-effort and
// never blocks the response to the signer: a missing secret or a
// failed Resend call is logged (console.error) and swallowed -- the
// signature has already been recorded by the time this runs, so a
// notification failure here must never turn into a signing failure.
// Same four RESEND_API_KEY/RESEND_FROM_ADDRESS/OWNER_REPLY_TO_EMAIL/
// OWNER_MAILING_ADDRESS secrets send-review-requests established,
// reused by the same names; email copy itself lives in
// ../_shared/share_notify.mjs.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project (see DECISIONS.md).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';
import { buildShareSignedEmail, canSign } from '../_shared/share_notify.mjs';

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

// Best-effort only -- the caller swallows whatever this throws, so a
// notification failure never turns into a signing failure. Four
// secrets missing just means no notification this time, same
// CAN-SPAM-driven gate send-review-requests established, reused by
// name.
async function notifyOwnerOfSignature(
  admin: ReturnType<typeof createClient>,
  share: { owner_id: string; title: string },
  signerName: string,
  signedAt: string
): Promise<void> {
  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  const resendFrom = Deno.env.get('RESEND_FROM_ADDRESS');
  const replyTo = Deno.env.get('OWNER_REPLY_TO_EMAIL');
  const mailingAddress = Deno.env.get('OWNER_MAILING_ADDRESS');
  if (!resendApiKey || !resendFrom || !replyTo || !mailingAddress) {
    console.error('share-sign: owner notification secrets are not configured; skipping signed email');
    return;
  }

  const { data: userData, error: userErr } = await admin.auth.admin.getUserById(share.owner_id);
  if (userErr || !userData?.user?.email) {
    console.error(`share-sign: could not resolve owner email for owner ${share.owner_id}:`, userErr);
    return;
  }

  const { subject, text } = buildShareSignedEmail({
    title: share.title,
    signerName,
    signedAt,
    replyTo,
    mailingAddress,
  });
  await sendOne(resendApiKey, resendFrom, userData.user.email, subject, text);
}

Deno.serve(async req => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 });
  }

  // Phase 9.4: 10 requests/min per caller IP -- tighter than
  // share-view, since this one writes. A real signer submits once;
  // ten is headroom for a mis-click/retry, not an invitation to spam.
  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'share-sign'), 10);
  if (!allowed) {
    return new Response(JSON.stringify({ error: 'Too many requests. Please wait a moment and try again.' }), { status: 429 });
  }

  let body: { token?: string; signerName?: string; signatureType?: string; signatureData?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid request body' }), { status: 400 });
  }

  const { token, signerName, signatureType, signatureData } = body;
  if (!token || !signerName || !signatureData || (signatureType !== 'typed' && signatureType !== 'drawn')) {
    return new Response(JSON.stringify({ error: 'Missing or invalid fields' }), { status: 400 });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: share, error: shareErr } = await admin
    .from('document_shares')
    .select('id, owner_id, title, expires_at')
    .eq('token', token)
    .maybeSingle();

  if (shareErr || !share) {
    return new Response(JSON.stringify({ error: 'This link is invalid.' }), { status: 404 });
  }

  if (new Date(share.expires_at).getTime() < Date.now()) {
    return new Response(JSON.stringify({ error: 'This link has expired.' }), { status: 410 });
  }

  // Step 17: canSign() is the same existing-signature check this
  // function always ran before, just pulled into ../_shared/
  // share_notify.mjs (see its own comment) so the exact decision that
  // makes every successful insert below the one-and-only signature for
  // this share -- and therefore the one-and-only "signed" notification
  // -- is importable and testable outside a live Deno/Postgres runtime.
  const signable = await canSign(admin, share.id);
  if (!signable) {
    return new Response(JSON.stringify({ error: 'This document has already been signed.' }), { status: 409 });
  }

  const signerIp = req.headers.get('x-forwarded-for') || null;

  const { data: inserted, error: insertErr } = await admin
    .from('document_signatures')
    .insert({
      share_id: share.id,
      owner_id: share.owner_id,
      signer_name: signerName,
      signature_type: signatureType,
      signature_data: signatureData,
      signer_ip: signerIp,
    })
    .select('signer_name, signature_type, signature_data, signed_at')
    .single();

  if (insertErr) {
    return new Response(JSON.stringify({ error: insertErr.message }), { status: 500 });
  }

  try {
    await notifyOwnerOfSignature(admin, { owner_id: share.owner_id, title: share.title }, inserted.signer_name, inserted.signed_at);
  } catch (err) {
    // Logged loudly, never retried, never surfaced to the signer --
    // the signature above is already recorded either way. See this
    // function's header for why a notification failure here must
    // never become a signing failure.
    console.error(`share-sign: failed to send signed notification for share ${share.id}:`, err);
  }

  return new Response(JSON.stringify({ signature: inserted }), {
    headers: { 'Content-Type': 'application/json' },
  });
});
