// MVP_BUILD_PLAN.md Step 18C: the unsubscribe link every
// send-rent-reminders email carries. Line-for-line the same shape as
// unsubscribe-soi-reminder/index.ts (read its header first) -- same
// no-session, token-only trust model, same idempotent/one-way
// semantics (no resubscribe flow; re-opting in goes back through
// roommate-ledger-update's set_reminder_optin action, the same way a
// fresh SoI opt-in would be a new row rather than this function
// reversing itself), same small self-contained HTML confirmation page
// rather than bare JSON.
//
// NOT invoked from this sandbox, for the same egress-policy reason as
// every other edge function in this project -- see DECISIONS.md.
//
// Deploy with verify_jwt: false, same as share-view/share-sign.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { withinRateLimit, callerKey } from '../_shared/rate_limit.ts';

function htmlPage(message: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Groundtruth — rent reminder unsubscribed</title>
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

  const allowed = await withinRateLimit(Deno.env.get('SUPABASE_DB_URL')!, callerKey(req, 'unsubscribe-rent-reminder'), 30);
  if (!allowed) {
    return new Response(htmlPage('Too many requests. Please wait a moment and try again.'), { status: 429, headers: { 'Content-Type': 'text/html' } });
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const { data: row, error: findErr } = await admin
    .from('roommate_rent_reminder_optins')
    .select('id, unsubscribed_at')
    .eq('unsubscribe_token', token)
    .maybeSingle();

  if (findErr || !row) {
    return new Response(htmlPage('This unsubscribe link is invalid.'), { status: 404, headers: { 'Content-Type': 'text/html' } });
  }

  if (!row.unsubscribed_at) {
    const { error: updateErr } = await admin
      .from('roommate_rent_reminder_optins')
      .update({ unsubscribed_at: new Date().toISOString() })
      .eq('id', row.id);
    if (updateErr) {
      return new Response(htmlPage('Something went wrong unsubscribing. Please try the link again.'), { status: 500, headers: { 'Content-Type': 'text/html' } });
    }
  }

  return new Response(
    htmlPage('You will not receive any further rent-due reminder emails for this roommate ledger.'),
    { headers: { 'Content-Type': 'text/html' } }
  );
});
