-- Groundtruth — accounts & storage schema.
--
-- Run this once, in the Supabase SQL editor, against a new project.
-- It creates one table — the cloud mirror of what the app already
-- stores in the browser's localStorage "library" — and locks every
-- row to its owner with Row Level Security, so the anon key that
-- ships in the client-side config can safely be public: Postgres
-- itself refuses any query that isn't scoped to auth.uid().
--
-- Nothing here runs automatically. This app has no server of its
-- own and never will for this piece — Supabase's own auth and
-- database are the entire backend, reached directly from the
-- browser with the anon key.
--
-- Scope, decided in Phase 7.1 (see DECISIONS.md): this file documents
-- only `agreements`, the one table set up by hand before this project
-- had migration tooling. Every table added from Phase 7.1 onward
-- (orders, order_items, audit_log, document_versions, feedback, ...)
-- lives in `supabase/migrations/` instead and is applied with
-- `mcp__Supabase__apply_migration`, not pasted here — the master
-- plan's own 7.1 instruction is "using Supabase migrations (not
-- manual SQL)", and folding new tables into this hand-run script
-- would recreate the exact manual-SQL drift that instruction exists
-- to get away from. `supabase/migrations/` is the source of truth for
-- the live schema going forward; this file is not kept in sync with
-- it and should not be treated as a full dump of the database.

create table if not exists public.agreements (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  document_id text not null,
  title text not null,
  answers jsonb not null default '{}'::jsonb,
  -- Added 2026-11-29 for MVP Step 12.1 (drift alert email). A COMPACT
  -- per-clause fingerprint of what this agreement was last generated
  -- from -- just [{id, checkedDate, status}] per clause actually used,
  -- not full clause bodies -- so the send-drift-alerts edge function
  -- (supabase/functions/send-drift-alerts) can tell whether the live
  -- corpus has moved since, without the app ever being open. The
  -- richer clauseSnapshots with full bodies (needed for the client's
  -- own word-level diff) stay client-side only, in the browser's
  -- localStorage library entry; this column only needs enough to
  -- detect THAT a clause changed, mirroring the same split audit_log
  -- already draws between clause_ids and clause_checked_dates.
  -- drift_alert_opted_in is whether this agreement's owner asked to be
  -- emailed when that happens (set from the account/library UI, off
  -- by default); last_drift_alert_hash is a fingerprint of the most
  -- recent drift that function has already sent an email about, so the
  -- same change is never re-sent, while a later, different change
  -- still is -- see that function's own header comment.
  clause_snapshot jsonb not null default '[]'::jsonb,
  drift_alert_opted_in boolean not null default false,
  last_drift_alert_hash text,
  generated_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- NOTE: the three columns above (clause_snapshot, drift_alert_opted_in,
-- last_drift_alert_hash) are new as of 2026-11-29. `create table if not
-- exists` only runs for a brand-new project -- an already-provisioned
-- project that ran this file before that date needs these added by
-- hand, the same as any other schema.sql change (never applied here
-- against any live/staging project):
--
--   alter table public.agreements
--     add column if not exists clause_snapshot jsonb not null default '[]'::jsonb,
--     add column if not exists drift_alert_opted_in boolean not null default false,
--     add column if not exists last_drift_alert_hash text;

create index if not exists agreements_user_id_idx on public.agreements(user_id);

alter table public.agreements enable row level security;

create policy "Users can view their own agreements"
  on public.agreements for select
  using (auth.uid() = user_id);

create policy "Users can insert their own agreements"
  on public.agreements for insert
  with check (auth.uid() = user_id);

create policy "Users can update their own agreements"
  on public.agreements for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete their own agreements"
  on public.agreements for delete
  using (auth.uid() = user_id);

-- Keeps updated_at honest on every write, so "last synced" can be
-- shown accurately without the client having to set it itself.
-- search_path is pinned rather than left to resolve at call time —
-- Supabase's linter flags a mutable search_path on a SECURITY DEFINER-
-- adjacent trigger function as a privilege-escalation surface (a
-- malicious schema earlier in an unpinned path could shadow `now()`).
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql
set search_path = public, pg_temp;

drop trigger if exists agreements_set_updated_at on public.agreements;
create trigger agreements_set_updated_at
  before update on public.agreements
  for each row execute function public.set_updated_at();
