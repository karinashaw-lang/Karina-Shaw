// MVP_BUILD_PLAN.md Step 8 audit (2026-11-29): unit tests for the two
// new pieces of event-handling logic this audit added to
// stripe-webhook/index.ts -- the stored-event-id idempotency claim and
// the charge.dispute.closed resolution decision. Both live in
// supabase/functions/_shared/webhook_idempotency.mjs, a plain ES
// module with no Deno-specific imports, specifically so they can be
// tested here against a mocked `sql` tag function and mocked Stripe
// event payloads, with no real Stripe account, Deno runtime, or
// Postgres connection -- the same pattern
// tests/release_document/test_document_engine_parity.js already uses
// for document_engine.mjs (see that test's own header comment).
//
// This does NOT exercise stripe-webhook/index.ts itself (that would
// need a real Deno runtime to run the Deno.serve handler, which this
// repo's Node-side test tooling doesn't have) -- it exercises the
// exact module index.ts imports and calls, so a regression in either
// function is caught here without needing one.
//
// Run directly: node tests/stripe/test_webhook_idempotency.js

let failures = 0;
function check(cond, msg) {
  if (cond) { console.log(`OK   ${msg}`); }
  else { console.log(`FAIL ${msg}`); failures++; }
}

// A minimal stand-in for the `postgres` package's tagged-template `sql`
// function, just enough to run claimEvent's one query. Mirrors the
// real table's unique constraint on event_id with an in-memory Set --
// `on conflict (event_id) do nothing returning event_id` becomes "add
// to the set if absent; return a row only if it was actually added."
function makeMockSql() {
  const claimedIds = new Set();
  async function sql(strings, ...values) {
    const text = strings.join('?');
    if (text.includes('insert into public.stripe_webhook_events')) {
      const [eventId] = values;
      if (claimedIds.has(eventId)) return [];
      claimedIds.add(eventId);
      return [{ event_id: eventId }];
    }
    throw new Error(`mock sql: unrecognized query in test: ${text}`);
  }
  return { sql, claimedIds };
}

function fakeEvent(id, type) {
  return { id, type, data: { object: {} } };
}

async function main() {
  const { claimEvent, disputeClosedOutcome } = await import(
    '../../supabase/functions/_shared/webhook_idempotency.mjs'
  );

  // ---- claimEvent: first delivery of an event id is claimed ----
  {
    const { sql, claimedIds } = makeMockSql();
    const event = fakeEvent('evt_first_delivery', 'checkout.session.completed');
    const claimed = await claimEvent(sql, event);
    check(claimed === true, 'claimEvent: returns true the first time an event id is seen');
    check(claimedIds.has('evt_first_delivery'), 'claimEvent: records the event id as claimed');
  }

  // ---- claimEvent: a replay of the same event id is a no-op ----
  {
    const { sql } = makeMockSql();
    const event = fakeEvent('evt_replayed', 'charge.refunded');
    const firstClaim = await claimEvent(sql, event);
    const secondClaim = await claimEvent(sql, event);
    const thirdClaim = await claimEvent(sql, { ...event, data: { object: { different: true } } });
    check(firstClaim === true, 'claimEvent: first delivery of a given id is claimed');
    check(secondClaim === false, 'claimEvent: a replay of the exact same event id is NOT re-claimed');
    check(thirdClaim === false, 'claimEvent: replay detection is keyed on event id, not on payload contents');
  }

  // ---- claimEvent: two different event ids are independent ----
  {
    const { sql } = makeMockSql();
    const claimedA = await claimEvent(sql, fakeEvent('evt_a', 'checkout.session.completed'));
    const claimedB = await claimEvent(sql, fakeEvent('evt_b', 'checkout.session.completed'));
    check(claimedA === true && claimedB === true, 'claimEvent: distinct event ids are each claimed independently');
  }

  // ---- claimEvent: out-of-order delivery of different event types for
  // the same underlying object still dedupes correctly, since dedup is
  // purely on event id -- a dispute.created and a later dispute.closed
  // for the SAME dispute have different event ids and must both go
  // through, while two deliveries of the SAME event id (a genuine
  // retry) must not. ----
  {
    const { sql } = makeMockSql();
    const created = await claimEvent(sql, fakeEvent('evt_dispute_created', 'charge.dispute.created'));
    const closed = await claimEvent(sql, fakeEvent('evt_dispute_closed', 'charge.dispute.closed'));
    const retryOfCreated = await claimEvent(sql, fakeEvent('evt_dispute_created', 'charge.dispute.created'));
    check(created === true, 'claimEvent: charge.dispute.created is claimed');
    check(closed === true, 'claimEvent: a later charge.dispute.closed (different event id) is also claimed');
    check(retryOfCreated === false, "claimEvent: a retry delivery of the dispute.created event id doesn't re-claim");
  }

  // ---- disputeClosedOutcome: the resolution decision table ----
  check(disputeClosedOutcome('won') === 'active', "disputeClosedOutcome('won') restores the entitlement to active");
  check(disputeClosedOutcome('lost') === 'disputed_lost', "disputeClosedOutcome('lost') finalizes the revocation");
  check(
    disputeClosedOutcome('warning_closed') === 'disputed_lost',
    "disputeClosedOutcome('warning_closed') (closed without the merchant winning) finalizes the revocation"
  );
  check(
    disputeClosedOutcome('charge_refunded') === 'disputed_lost',
    "disputeClosedOutcome('charge_refunded') finalizes rather than restoring -- that status still isn't 'won'"
  );
  check(disputeClosedOutcome('won') !== disputeClosedOutcome('lost'), 'disputeClosedOutcome: won and lost are never the same outcome');

  console.log(`\n${failures === 0 ? 'OK' : 'FAIL'}: ${failures} failure(s)`);
  if (failures > 0) process.exit(1);
  console.log('stripe-webhook idempotency/dispute-resolution unit tests passed');
}

main().catch(e => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
