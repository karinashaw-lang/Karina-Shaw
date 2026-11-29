-- MVP_BUILD_PLAN.md Step 8 audit (2026-11-29): stripe-webhook/index.ts
-- handled charge.dispute.created (revoke to 'disputed', pending review
-- -- see that function's own header comment and MVP_SPEC.md's
-- dispute-handling requirement) but had no handling at all for
-- charge.dispute.closed, the event that actually resolves a dispute
-- one way or the other. Without it, a dispute the merchant WON left
-- the buyer's access revoked forever -- exactly the "auto-revoke
-- permanently on a dispute that could resolve in the merchant's favor"
-- outcome Step 8's "pending review" wording means to avoid. This
-- migration adds the status value the new handling needs
-- ('disputed_lost', for a dispute that closed WITHOUT resolving for
-- the merchant -- 'lost', 'warning_closed', etc. -- distinct from
-- 'disputed', which now means "pending review, not yet resolved either
-- way") plus two columns so a dispute's reason/timestamp is visible on
-- the entitlement row for admin review -- the smallest version of
-- Step 8's "flag the account" this project's actual schema supports
-- today: there is no separate accounts/profiles table yet (confirmed
-- by grepping every migration for one), only auth.users and
-- entitlements, so the entitlement row itself -- already keyed by
-- user_id -- is where "flag" has somewhere real to live without
-- inventing a whole admin-facing accounts feature this audit wasn't
-- scoped to build. See OWNER_TODO.md's new entry for what a fuller
-- account-level flag (e.g. blocking future purchases after N disputes)
-- would need and why that's a product decision, not a code gap, this
-- session is leaving to the owner.

alter table public.entitlements
  drop constraint if exists entitlements_status_check;
alter table public.entitlements
  add constraint entitlements_status_check
  check (status in ('active', 'refunded', 'disputed', 'disputed_lost'));

alter table public.entitlements
  add column if not exists dispute_reason text;
alter table public.entitlements
  add column if not exists disputed_at timestamptz;

comment on column public.entitlements.dispute_reason is
  'Stripe Dispute.reason as of the charge.dispute.created event that revoked this row (e.g. "fraudulent", "product_not_received") -- for admin review, not shown to the buyer anywhere.';
comment on column public.entitlements.disputed_at is
  'When charge.dispute.created first revoked this row. Left in place even if the dispute later resolves for the merchant (status returns to active) as a record that a dispute happened at all.';
comment on constraint entitlements_status_check on public.entitlements is
  '''disputed'' = a dispute is open, pending review (access revoked, may be restored). ''disputed_lost'' = a charge.dispute.closed event resolved the dispute without the merchant winning (access revoked permanently, distinct from ''refunded'', which implies an actual refund).';
