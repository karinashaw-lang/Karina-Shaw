// MVP_BUILD_PLAN.md Step 17: "signature/viewed notifications" --
// pure, dependency-free email copy for the two sender notifications
// share-view/index.ts and share-sign/index.ts send: the recipient's
// first view of a shared link, and the recipient's signature of it.
// Factored out the same way drift_detection.mjs/soi_reminder.mjs
// already are (see either file's own header), so it can be imported
// unmodified by the real Deno edge functions AND by a plain Node test
// (tests/sharing/share_notify.js) with no Deno runtime involved --
// the "exercise the real logic, not a reimplementation of it"
// approach this project uses throughout (document_engine.mjs's own
// header says the same).
//
// Facts only, per "inform, never advise": the document's title, which
// event happened (viewed/signed), and when -- nothing about what the
// sender or the recipient should do about it beyond pointing back at
// the account page by name, the same low-key phrasing
// send-drift-alerts/index.ts's own buildEmail() already uses for a
// status email like this one. Transactional, not marketing: no
// incentive, no promotional framing, no urgency -- just what happened
// and when, plus the same reply-to/mailing-address footer every other
// email this project sends already carries.
//
// Plain ESM, zero DOM/Node/Deno-specific APIs -- same discipline as
// drift_detection.mjs/soi_reminder.mjs/document_engine.mjs, for the
// same reason.

// Deliberately pinned to UTC rather than the server's local time zone
// (which an edge function has no control over, and which would make
// the exact same event report a different clock time depending on
// where it happened to run) -- the fact stated is "this is when it
// happened," not "this is what your local clock would have read."
function formatTimestamp(isoString) {
  const formatted = new Date(isoString).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  });
  return `${formatted} UTC`;
}

// The share-view notification. Sent at most once per share link, ever
// -- share-view/index.ts only calls this after it has already,
// atomically, claimed document_shares.first_viewed_at for this share
// (see that column's own migration comment for why the claim happens
// first) -- never on a later, repeat view of the same link.
export function buildShareViewedEmail({ title, viewedAt, replyTo, mailingAddress }) {
  const subject = `"${title}" was opened`;
  const text = `Hi,

The link you shared for "${title}" was opened for the first time on ${formatTimestamp(viewedAt)}.

This is the only "opened" notification for this link -- later opens of the same link don't generate another one.

See your account for this document's sharing and signature history.

Questions or feedback instead? Just reply to this email -- ${replyTo}.

-- Groundtruth

${mailingAddress}`;
  return { subject, text };
}

// The share-sign notification. share-sign/index.ts only reaches the
// code that calls this after a signature insert has actually
// succeeded, and that insert is itself allowed to succeed at most
// once per share_id (the function's own pre-insert check) -- so this
// is already naturally sent at most once per share link, with no
// separate dedup tracking needed the way the viewed notification
// needs first_viewed_at.
export function buildShareSignedEmail({ title, signerName, signedAt, replyTo, mailingAddress }) {
  const subject = `"${title}" was signed`;
  const text = `Hi,

"${title}" was signed by ${signerName} on ${formatTimestamp(signedAt)}.

See your account for the signed copy.

Questions or feedback instead? Just reply to this email -- ${replyTo}.

-- Groundtruth

${mailingAddress}`;
  return { subject, text };
}

// Atomically claims this share's "first view" notification slot and
// reports whether THIS call won it. Mirrors exactly the one Postgres
// statement share-view/index.ts needs
// (`update document_shares set first_viewed_at = now() where id = ...
// and first_viewed_at is null returning id`) through the same
// chainable shape supabase-js already exposes -- pulled out here, not
// left inline in index.ts, specifically so the dedup DECISION (not
// the network call) can be exercised from a plain Node test against a
// minimal mock admin client, the same `claimEvent(sql, event)`
// pattern webhook_idempotency.mjs already uses for
// stripe-webhook/index.ts (see that file's own header comment). The
// real atomicity against two near-simultaneous requests still comes
// from Postgres's `where first_viewed_at is null` (a single
// statement, not a read-then-write) -- this function just names that
// one operation so it has one place to call from and one place to
// test against.
//
// `admin` is whatever client exposes
// `.from(table).update(fields).eq(col, val).is(col2, val2)
// .select(cols).maybeSingle()` returning `{ data, error }` -- the real
// supabase-js client in production, a minimal mock in
// tests/share/share_notify.js.
export async function claimFirstView(admin, shareId) {
  const { data, error } = await admin
    .from('document_shares')
    .update({ first_viewed_at: new Date().toISOString() })
    .eq('id', shareId)
    .is('first_viewed_at', null)
    .select('id')
    .maybeSingle();
  return Boolean(data) && !error;
}

// Reports whether a share can still be signed: true the first time
// it's asked about a given shareId, false every time after (a
// signature already exists for it). Mirrors share-sign/index.ts's own
// pre-insert check against public.document_signatures -- pulled out
// for the same reason claimFirstView is, so a plain Node test can
// exercise the real decision without a live Postgres connection. The
// actual one-signature-per-share guarantee still comes from this
// check running synchronously, inside the same request, immediately
// before the one insert that's allowed to succeed -- see
// share-sign/index.ts's own header for why that's enough without a
// database-level unique constraint.
export async function canSign(admin, shareId) {
  const { data } = await admin
    .from('document_signatures')
    .select('id')
    .eq('share_id', shareId)
    .maybeSingle();
  return !data;
}

export { formatTimestamp };
