// MVP_BUILD_PLAN.md Step 16: "unsubscribe works." The link every
// send-soi-reminders email carries. Same no-session, token-only trust
// model share-view/share-sign already use for a link opened from an
// email or sent to someone with no account (see share-view/index.ts's
// own header) -- verify_jwt: false, the token in the URL is the only
// credential, checked here against the live project with the
// service-role key, which is exactly why
// soi_reminder_optins has no anon-facing update policy at all
// (see the migration's own comment) -- a direct table write was never
// the intended path in.
//
// Idempotent and one-way: unsubscribing twice, or clicking an
// already-used link, just confirms the same thing again rather than
// erroring -- there is no resubscribe flow, matching
// send-review-requests' own one-way opt-out. Returns a small, self-
// contained HTML confirmation page (this project has no other static
// page for this one purpose, and a one-line confirmation doesn't
// warrant a new one) rather than bare JSON, since a real person
// clicking an email link expects something readable, not a JSON blob.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
//
// Deploy with verify_jwt: false, same as share-view/share-sign.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';

function htmlPage(message: string): string {
  // Plain, static, no inline script -- nothing here needs one.
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Groundtruth — reminder unsubscribed</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family: system-ui, sans-serif; max-width: 480px; margin: 48px auto; padding: 0 16px; color: #1a1a1a;">
<p>${message}</p>
</body>
</html>`;
}

Deno.serve(async req => {
  const url = new URL(req.url);
  const token = url.searchParams.get('token');
  if (!token) {
    return new Response(htmlPage('Missing unsubscribe link.'), { status: 400, headers: { 'Content-Type': 'text/html' } });
  }

  // Phase 9.4's own convention (share-view/share-sign): bounds abuse
  // of a public, token-checking endpoint. Generous, since a real
  // person clicks this once from an email.
  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'unsubscribe-soi-reminder'), 30);
  if (!allowed) {
    return new Response(htmlPage('Too many requests. Please wait a moment and try again.'), { status: 429, headers: { 'Content-Type': 'text/html' } });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: row, error: findErr } = await admin
    .from('soi_reminder_optins')
    .select('id, unsubscribed_at')
    .eq('unsubscribe_token', token)
    .maybeSingle();

  if (findErr || !row) {
    return new Response(htmlPage('This unsubscribe link is invalid.'), { status: 404, headers: { 'Content-Type': 'text/html' } });
  }

  if (!row.unsubscribed_at) {
    const { error: updateErr } = await admin
      .from('soi_reminder_optins')
      .update({ unsubscribed_at: new Date().toISOString() })
      .eq('id', row.id);
    if (updateErr) {
      return new Response(htmlPage('Something went wrong unsubscribing. Please try the link again.'), { status: 500, headers: { 'Content-Type': 'text/html' } });
    }
  }

  return new Response(
    htmlPage('You will not receive any further Statement of Information reminder emails for this filing.'),
    { headers: { 'Content-Type': 'text/html' } }
  );
});
