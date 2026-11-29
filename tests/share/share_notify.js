// MVP_BUILD_PLAN.md Step 17 ("signature/viewed notifications")
// acceptance: "a seeded share triggers exactly one viewed + one
// signed email; repeat views don't spam." This exercises the real,
// dependency-free module share-view/index.ts and share-sign/index.ts
// both import -- supabase/functions/_shared/share_notify.mjs
// (claimFirstView/canSign for the dedup decisions,
// buildShareViewedEmail/buildShareSignedEmail for the copy) -- against
// a minimal mock "admin" client backed by an in-memory Map, the same
// `claimEvent(sql, event)` approach
// tests/stripe/test_webhook_idempotency.js already uses for
// webhook_idempotency.mjs (see that test's own header comment for why
// this is "the exact module index.ts imports and calls," not a
// reimplementation of it). This does NOT exercise share-view/index.ts
// or share-sign/index.ts themselves -- that would need a live Deno
// runtime and a real Postgres connection, which this sandbox has
// neither of, for the documented egress-policy reason every edge
// function's own header gives.
//
// Run directly: node tests/share/share_notify.js
const fs = require('fs');
const path = require('path');

const checks = [];
function check(name, cond, detail) {
  checks.push({ name, ok: !!cond, detail });
}

// A minimal stand-in for the slice of the supabase-js chainable query
// builder claimFirstView()/canSign() actually use. Backed by two plain
// Maps, keyed the same way the real tables are (document_shares.id,
// document_signatures.share_id) -- just enough to prove the dedup
// decisions, not a general-purpose Postgres/PostgREST mock.
function makeMockAdmin({ shares, signatures }) {
  function builder(table) {
    const state = { updateFields: null, filters: {} };
    const self = {
      update(fields) { state.updateFields = fields; return self; },
      select(_cols) { return self; },
      eq(col, val) { state.filters[col] = { op: 'eq', val }; return self; },
      is(col, val) { state.filters[col] = { op: 'is', val }; return self; },
      async maybeSingle() {
        if (table === 'document_shares' && state.updateFields) {
          // Mirrors `update document_shares set first_viewed_at = ...
          // where id = :id and first_viewed_at is null returning id`:
          // zero rows match (data: null) unless the row exists AND
          // the `is(col, null)` filter's own condition actually holds
          // against the row's CURRENT state.
          const id = state.filters.id && state.filters.id.val;
          const row = shares.get(id);
          if (!row) return { data: null, error: null };
          for (const [col, f] of Object.entries(state.filters)) {
            if (f.op === 'is' && row[col] !== f.val) return { data: null, error: null };
          }
          Object.assign(row, state.updateFields);
          return { data: { id }, error: null };
        }
        if (table === 'document_signatures' && !state.updateFields) {
          // Mirrors `select id from document_signatures where
          // share_id = :shareId` (at most one row, by construction).
          const shareId = state.filters.share_id && state.filters.share_id.val;
          return { data: signatures.get(shareId) || null, error: null };
        }
        throw new Error(`mock admin: unhandled query on "${table}"`);
      },
    };
    return self;
  }
  return { from: builder };
}

async function main() {
  const { claimFirstView, canSign, buildShareViewedEmail, buildShareSignedEmail } = await import(
    'file://' + path.resolve(__dirname, '../../supabase/functions/_shared/share_notify.mjs')
  );

  // ---- a seeded share: first view claims the notification slot ----
  {
    const shares = new Map([['share_1', { first_viewed_at: null }]]);
    const signatures = new Map();
    const admin = makeMockAdmin({ shares, signatures });

    const firstView = await claimFirstView(admin, 'share_1');
    check('first view of a seeded share claims the first-view slot (email-worthy)', firstView === true);
    check('claiming the slot actually records first_viewed_at on the row', !!shares.get('share_1').first_viewed_at);

    // ---- repeat views of the SAME link: never re-claim, never spam ----
    const secondView = await claimFirstView(admin, 'share_1');
    const thirdView = await claimFirstView(admin, 'share_1');
    check('a second view of the same link does not re-claim (no second email)', secondView === false);
    check('a third view of the same link still does not re-claim', thirdView === false);

    // ---- exactly one email-worthy claim across any number of views ----
    const totalClaims = [firstView, secondView, thirdView].filter(Boolean).length;
    check('exactly one of three views on this link was email-worthy', totalClaims === 1, `${totalClaims} claim(s)`);
  }

  // ---- a second, independent share: its own first view is unaffected
  // by the first share already having been claimed ----
  {
    const shares = new Map([
      ['share_1', { first_viewed_at: new Date().toISOString() }], // already viewed
      ['share_2', { first_viewed_at: null }], // brand new
    ]);
    const admin = makeMockAdmin({ shares, signatures: new Map() });
    const claimOnAlreadyViewed = await claimFirstView(admin, 'share_1');
    const claimOnFresh = await claimFirstView(admin, 'share_2');
    check('a share already marked viewed is never re-claimed', claimOnAlreadyViewed === false);
    check('a different, brand-new share is claimed independently', claimOnFresh === true);
  }

  // ---- signing: the share can be signed once, and exactly once more
  // notification fires for it ----
  {
    const shares = new Map([['share_1', { first_viewed_at: new Date().toISOString() }]]);
    const signatures = new Map();
    const admin = makeMockAdmin({ shares, signatures });

    const signableBeforeSigning = await canSign(admin, 'share_1');
    check('an unsigned share can be signed (one more notification, on top of the view)', signableBeforeSigning === true);

    // Simulates the one insert share-sign/index.ts performs immediately
    // after this exact check passes -- see that function's header for
    // why the check and the insert, run in the same request, are what
    // make this naturally one-shot with no separate dedup column.
    signatures.set('share_1', { id: 'sig_1' });

    const signableAfterSigning = await canSign(admin, 'share_1');
    check('once signed, the same share can never be signed -- or notified -- again', signableAfterSigning === false);

    const signableAgain = await canSign(admin, 'share_1');
    check('repeated checks after signing stay false (no further signed emails)', signableAgain === false);
  }

  // ---- email copy: facts only (title, event, timestamp), no advisory
  // phrasing -- the same lint/advisory_phrases.json list copy_lint.py
  // enforces on the rest of the app's user-facing copy, run here by
  // hand against the two new email bodies, per this project's own
  // "scan raw text, comments included" discipline (copy_lint.py's own
  // docstring). ----
  const ADVISORY_PHRASES = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../lint/advisory_phrases.json'), 'utf-8'));

  function findAdvisoryHits(text) {
    const lower = text.toLowerCase();
    return ADVISORY_PHRASES.filter(phrase => lower.includes(phrase.toLowerCase()));
  }

  const viewedEmail = buildShareViewedEmail({
    title: 'Freelance Service Agreement',
    viewedAt: '2026-11-29T18:05:00.000Z',
    replyTo: 'owner-reply@example.com',
    mailingAddress: '123 Main St, Sacramento, CA 95814',
  });
  check('the viewed email states the document title', viewedEmail.text.includes('Freelance Service Agreement') && viewedEmail.subject.includes('Freelance Service Agreement'));
  check('the viewed email states which event happened ("opened")', /opened/i.test(viewedEmail.subject) && /opened/i.test(viewedEmail.text));
  check('the viewed email states a concrete timestamp', /2026/.test(viewedEmail.text) && /UTC/.test(viewedEmail.text), viewedEmail.text);
  check('the viewed email says repeat opens of the same link will not generate another email', /only.*notification/i.test(viewedEmail.text) || /later opens.*don't generate another/i.test(viewedEmail.text));
  check('the viewed email carries the reply-to address', viewedEmail.text.includes('owner-reply@example.com'));
  check('the viewed email carries the CAN-SPAM mailing address', viewedEmail.text.includes('123 Main St, Sacramento, CA 95814'));
  check('the viewed email contains no advisory phrasing (lint/advisory_phrases.json)', findAdvisoryHits(viewedEmail.text).length === 0, JSON.stringify(findAdvisoryHits(viewedEmail.text)));

  const signedEmail = buildShareSignedEmail({
    title: 'Freelance Service Agreement',
    signerName: 'Jordan Rivera',
    signedAt: '2026-11-30T09:15:00.000Z',
    replyTo: 'owner-reply@example.com',
    mailingAddress: '123 Main St, Sacramento, CA 95814',
  });
  check('the signed email states the document title', signedEmail.text.includes('Freelance Service Agreement') && signedEmail.subject.includes('Freelance Service Agreement'));
  check('the signed email states which event happened ("signed") and by whom', /signed/i.test(signedEmail.subject) && signedEmail.text.includes('Jordan Rivera'));
  check('the signed email states a concrete timestamp', /2026/.test(signedEmail.text) && /UTC/.test(signedEmail.text), signedEmail.text);
  check('the signed email carries the reply-to address', signedEmail.text.includes('owner-reply@example.com'));
  check('the signed email carries the CAN-SPAM mailing address', signedEmail.text.includes('123 Main St, Sacramento, CA 95814'));
  check('the signed email contains no advisory phrasing (lint/advisory_phrases.json)', findAdvisoryHits(signedEmail.text).length === 0, JSON.stringify(findAdvisoryHits(signedEmail.text)));

  // Neither email carries any recipient-identifying data beyond the
  // event itself (no signer IP, no answers/clause snapshot content) --
  // Global Rule 12's "no recipient data beyond the view/sign event"
  // applies to what's ANALYZED/LOGGED, but it's worth the same
  // discipline in what leaves this project in an email too.
  check('the signed email states only the facts the function actually passes in (title, signer name, timestamp) -- no other fields leak into the copy', !/share_id|owner_id|signature_data|signer_ip/i.test(signedEmail.text));

  const failed = checks.filter(c => !c.ok);
  checks.forEach(c => console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}${!c.ok && c.detail ? ' -- ' + c.detail : ''}`));
  console.log(`\n${checks.length - failed.length}/${checks.length} share-notify checks passed.`);
  if (failed.length) process.exit(1);
  console.log('share-view/share-sign notification unit tests passed');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
