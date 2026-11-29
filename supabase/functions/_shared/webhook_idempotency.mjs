// Step 8 audit fix: stripe-webhook/index.ts already had idempotent
// *handlers* (the checkout.session.completed upsert is keyed on the
// Checkout Session id; charge.refunded/charge.dispute.created just set
// a status, which is a no-op to re-set) but no literal "stored event
// ids, replays are no-ops" mechanism the way MVP_BUILD_PLAN.md's Step 8
// asks for -- a webhook whose *handler* happens to be idempotent today
// is one accidental future handler away from not being. This file is
// that mechanism, plus the one other piece of new event-handling logic
// this audit added (charge.dispute.closed resolution).
//
// Pulled out into a plain ES module with no Deno-specific imports --
// not left inline in stripe-webhook/index.ts -- specifically so it can
// be unit-tested from Node with a mocked `sql` tag function and mocked
// Stripe event payloads, instead of needing a real Deno runtime or a
// real Postgres/Stripe connection. Same pattern
// tests/release_document/test_document_engine_parity.js already uses
// for document_engine.mjs (see that test's own header comment): a
// shared .mjs file that both a Deno edge function (via a relative
// `../_shared/....mjs` import, exactly like that function's own
// document_engine.mjs import) and a plain Node test (via dynamic
// import()) load as the exact same code. See
// tests/stripe/test_webhook_idempotency.js for the test.

// Claims this Stripe event id in public.stripe_webhook_events
// (migration 20261129000000_stripe_webhook_idempotency.sql). Returns
// false when the id was already claimed -- a replay of an event Stripe
// has already delivered and this function has already processed once
// -- so the caller should ack and return without reprocessing anything.
// Returns true the first time an id is seen, in which case the caller
// should go on to actually handle the event.
//
// A unique constraint on event_id plus `on conflict ... do nothing`
// (not a prior SELECT-then-INSERT) is what makes this safe under two
// concurrent deliveries of the same event id, which Stripe's own docs
// say can happen (at-least-once delivery, including deliberate retries
// after a timeout) -- a plain "select, then insert if missing" has a
// race window a tagged-template upsert with a real constraint doesn't.
export async function claimEvent(sql, event) {
  const rows = await sql`
    insert into public.stripe_webhook_events (event_id, event_type)
    values (${event.id}, ${event.type})
    on conflict (event_id) do nothing
    returning event_id
  `;
  return rows.length > 0;
}

// What a charge.dispute.closed event should do to the entitlement row
// it correlates to (by payment_intent, the same correlation
// charge.refunded/charge.dispute.created already use), given the
// dispute's own final `status` field.
//
// 'won' means the dispute resolved for the merchant -- the access
// charge.dispute.created put on hold "pending review" (per
// MVP_SPEC.md's dispute-handling requirement, quoted in
// stripe-webhook/index.ts's own header comment) should be restored,
// not left revoked forever over a dispute the merchant won. Any other
// closed status Stripe defines ('lost', 'warning_closed',
// 'charge_refunded', ...) means it did not resolve for the merchant --
// the hold becomes permanent ('disputed_lost'), distinct from the
// pending-review 'disputed' status and from 'refunded' (which implies
// an actual charge.refunded event, not a dispute outcome).
//
// Pure (no I/O) so the decision table itself has its own test with no
// database or Stripe mock involved at all.
export function disputeClosedOutcome(disputeStatus) {
  return disputeStatus === 'won' ? 'active' : 'disputed_lost';
}
