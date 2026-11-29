-- MVP_BUILD_PLAN.md Step 8 audit (2026-11-29): stripe-webhook/index.ts
-- already handled replays safely in practice (the
-- checkout.session.completed upsert is keyed on the Checkout Session
-- id; charge.refunded/charge.dispute.created just re-set a status,
-- which is a no-op to re-set) but had no literal "stored event ids,
-- replays are no-ops" mechanism the way Step 8's own text asks for.
-- This table is that mechanism: one row per Stripe event id this
-- webhook has ever actually started processing, claimed with
-- `on conflict (event_id) do nothing` before any handler runs (see
-- supabase/functions/_shared/webhook_idempotency.mjs's claimEvent) --
-- not a backstop for a handler that might not be idempotent, a literal
-- record of "has this exact event id been seen before," same
-- intent/shape Stripe's own webhook-reliability docs recommend.
--
-- RLS enabled with NO policies on purpose, same reasoning as
-- 20261029000000_rate_limits.sql's rate_limits table: this must never
-- be reachable through the public REST API in either direction. The
-- webhook reaches it only through its own direct Postgres connection
-- (SUPABASE_DB_URL), which bypasses PostgREST/RLS as a privileged
-- connection -- the same path that function already uses for every
-- other write it makes.
create table public.stripe_webhook_events (
  event_id text primary key,
  event_type text not null,
  received_at timestamptz not null default now()
);

alter table public.stripe_webhook_events enable row level security;

comment on table public.stripe_webhook_events is
  'One row per Stripe webhook event id this project has started processing -- the idempotency ledger MVP_BUILD_PLAN.md Step 8 asks for. Written only by stripe-webhook via a direct Postgres connection; no REST-reachable policy exists in either direction.';
