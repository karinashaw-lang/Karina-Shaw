-- MVP_BUILD_PLAN.md Step 18C: "Roommate hub (glue)." After a Roommate
-- Agreement (data/documents.json's roommate_agreement), an opt-in,
-- plain-utility shared expense ledger scoped to that one agreement,
-- plus opt-in monthly rent-due reminders. Explicitly NOT a legal
-- document itself (Step 18C.3): it records amounts and reminds, and
-- never characterizes the legal effect of a payment, a balance, or a
-- missed payment (Step 18C.4) -- see
-- supabase/functions/_shared/roommate_ledger.mjs's own header for the
-- pure balance math this schema's rows feed, and roommate_hub.js's
-- header for the client-side half.
--
-- Step 18C.2's actual instruction: "Roommates join via the existing
-- share flow -- no account to view balances and mark payments,
-- accounts only for cloud sync." That is Phase 7.5's
-- document_shares/document_signatures trust model exactly (see
-- 20261028000000_baseline.sql's own comment and
-- share-view/index.ts's header): a table with RLS enabled and ONLY
-- owner-scoped (auth.uid()) policies, no anon-facing policy of any
-- kind, because the intended path in for a non-account-holder is never
-- a direct table read/write -- it's a token checked in code, by a
-- Deno.serve edge function running with the service-role key
-- (roommate-ledger-view/roommate-ledger-update, mirroring
-- share-view/share-sign one-for-one). This migration mirrors that
-- shape for all four tables below, not a new auth model: every table
-- here carries owner-scoped RLS for the signed-in agreement owner
-- (who already has a session, exactly like account.js's own
-- renderShareSection()/renderSharedDocuments()) and nothing else --
-- the roommate who joins by link has no row-level access of their own
-- to grant or restrict, because they never talk to PostgREST directly.
--
-- This migration is written, not applied, to any project as part of
-- this change -- see MVP_BUILD_PLAN.md Step 18C's own instructions
-- and DECISIONS.md's "never apply a migration from this sandbox"
-- discipline. Apply it the normal way (`supabase db push`, or the
-- dashboard's SQL editor) when ready.

-- ---------------------------------------------------------------
-- roommate_ledgers: one row per opted-in agreement. Scoped to
-- roommate_agreement specifically (Step 18C.1: "After a roommate
-- agreement"), not any document id, the same deliberate restriction
-- soi_reminder_optins.document_id places on its own two formation
-- document ids.
-- ---------------------------------------------------------------
create table public.roommate_ledgers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  -- Same 192-bit crypto.getRandomValues() token document_shares.token
  -- already uses (account.js's generateShareToken(), reused by name,
  -- not reinvented) -- what a roommate's link carries, checked by
  -- roommate-ledger-view/roommate-ledger-update against this column
  -- with the service-role key, the same way share-view/share-sign
  -- check document_shares.token. Not brute-forceable at any
  -- rate-limited pace, same reasoning rate_limit.ts's header gives for
  -- that token.
  token text not null unique,
  -- Restricted to the one real document this feature is "after," the
  -- same way soi_reminder_optins.document_id is restricted to its two
  -- real formation documents -- not a general-purpose ledger feature
  -- for any document.
  document_id text not null default 'roommate_agreement' check (document_id = 'roommate_agreement'),
  -- Display title only (e.g. the saved library entry's own title, "123
  -- Main St roommate agreement") -- never re-derived from a live
  -- document render, same "freeze what was true when this was
  -- created" discipline document_shares.title already follows.
  title text not null,
  -- The named Roommates at the time this ledger was opted into, taken
  -- from the agreement's own fields (roommate1Name, roommate2Name,
  -- additionalRoommateNames split on ";") -- a plain jsonb array of
  -- strings, e.g. ["Jordan Alex Lee", "Morgan Lee"]. Historical
  -- entries/payments store their own split as of when they were
  -- recorded (see roommate_ledger_entries.split below), so a later
  -- edit to this list never retroactively changes a past record.
  roommate_names jsonb not null default '[]'::jsonb,
  check (jsonb_typeof(roommate_names) = 'array'),
  -- Step 18C.1: "split evenly or by a stated ratio -- check the
  -- document's fields for whether a split ratio is specified." As of
  -- this migration, roommate_agreement's own fields (data/
  -- documents.json) have no split-ratio field, so every real row
  -- today leaves this null and every entry defaults to an even split
  -- among roommate_names -- see computeSplit() in
  -- ../functions/_shared/roommate_ledger.mjs for exactly that
  -- fallback. The column exists so a future stated-ratio field on the
  -- document (or a ratio a roommate records by hand) has somewhere to
  -- live without a second migration -- null, not an empty object, is
  -- what "no ratio specified, use an even split" means throughout this
  -- feature.
  split_ratios jsonb,
  check (split_ratios is null or jsonb_typeof(split_ratios) = 'object'),
  -- Copied from the agreement's own totalMonthlyRent field at opt-in
  -- time -- what send-rent-reminders' email states as the rent amount
  -- and what the hub suggests as a monthly expense amount; a plain
  -- number, not re-derived from any live document state.
  total_monthly_rent numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index roommate_ledgers_owner_id_idx on public.roommate_ledgers(owner_id);
alter table public.roommate_ledgers enable row level security;
create policy "Owners can view their own roommate ledgers" on public.roommate_ledgers
  for select using ((select auth.uid()) = owner_id);
create policy "Owners can create their own roommate ledgers" on public.roommate_ledgers
  for insert with check ((select auth.uid()) = owner_id);
create policy "Owners can update their own roommate ledgers" on public.roommate_ledgers
  for update using ((select auth.uid()) = owner_id);
create policy "Owners can delete their own roommate ledgers" on public.roommate_ledgers
  for delete using ((select auth.uid()) = owner_id);

drop trigger if exists roommate_ledgers_set_updated_at on public.roommate_ledgers;
create trigger roommate_ledgers_set_updated_at before update on public.roommate_ledgers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------
-- roommate_ledger_entries: one shared expense per row ("who paid
-- what"). The split is computed and frozen at insert time
-- (roommate_ledger.mjs's computeSplit(), called by
-- roommate-ledger-update before the insert) -- never recomputed later
-- from a change to roommate_names/split_ratios, the same
-- "freeze what was true when this was created" discipline
-- document_shares freezes clause_snapshots/corpus_version with.
-- ---------------------------------------------------------------
create table public.roommate_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.roommate_ledgers(id) on delete cascade,
  description text not null,
  amount numeric not null check (amount > 0),
  paid_by text not null,
  -- {name: shareAmount}, numeric values summing to `amount` (checked
  -- in application code -- roommate_ledger.mjs's computeSplit() is
  -- what actually produces this object; no database-level sum
  -- constraint, since enforcing it in SQL on a jsonb map would just
  -- re-implement that same pure function a second time in a CHECK
  -- expression).
  split jsonb not null default '{}'::jsonb,
  check (jsonb_typeof(split) = 'object'),
  created_at timestamptz not null default now()
);

create index roommate_ledger_entries_ledger_id_idx on public.roommate_ledger_entries(ledger_id);
alter table public.roommate_ledger_entries enable row level security;
create policy "Owners can view entries on their own roommate ledgers" on public.roommate_ledger_entries
  for select using (exists (
    select 1 from public.roommate_ledgers l where l.id = ledger_id and l.owner_id = (select auth.uid())
  ));
create policy "Owners can delete entries on their own roommate ledgers" on public.roommate_ledger_entries
  for delete using (exists (
    select 1 from public.roommate_ledgers l where l.id = ledger_id and l.owner_id = (select auth.uid())
  ));
-- Deliberately NO insert/update policy for a client, owner included:
-- every real write to this table goes through
-- roommate-ledger-update/index.ts (service-role key, token-checked),
-- exactly the way share-sign is the only writer of
-- document_signatures even though its owner_id column lets the
-- owner's own session read the rows back afterward. This is what
-- "join via the share flow, not a new auth model" actually means for
-- writes, not just reads: the owner who opted in still records their
-- own expenses by opening their own ledger's link, the same page a
-- roommate with no account uses -- there is exactly one write path,
-- not an owner-only one plus a separate token-only one.

-- ---------------------------------------------------------------
-- roommate_ledger_payments: a roommate-to-roommate settle-up payment
-- ("mark payments" -- Step 18C.2/18C.5). Separate from
-- roommate_ledger_entries (a shared expense) rather than one unioned
-- table, because the two rows mean different things to the balance
-- math (roommate_ledger.mjs's computeBalances(): an entry creates
-- amounts owed, a payment reduces one) and keeping them separate
-- tables is clearer than a `kind` discriminator column on one.
-- ---------------------------------------------------------------
create table public.roommate_ledger_payments (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.roommate_ledgers(id) on delete cascade,
  from_name text not null,
  to_name text not null,
  amount numeric not null check (amount > 0),
  note text,
  created_at timestamptz not null default now()
);

create index roommate_ledger_payments_ledger_id_idx on public.roommate_ledger_payments(ledger_id);
alter table public.roommate_ledger_payments enable row level security;
create policy "Owners can view payments on their own roommate ledgers" on public.roommate_ledger_payments
  for select using (exists (
    select 1 from public.roommate_ledgers l where l.id = ledger_id and l.owner_id = (select auth.uid())
  ));
create policy "Owners can delete payments on their own roommate ledgers" on public.roommate_ledger_payments
  for delete using (exists (
    select 1 from public.roommate_ledgers l where l.id = ledger_id and l.owner_id = (select auth.uid())
  ));
-- Same "no client insert/update policy, service-role key only" shape
-- as roommate_ledger_entries above, same reason.

-- ---------------------------------------------------------------
-- roommate_rent_reminder_optins: one row per roommate who opted into
-- monthly rent-due reminders (Step 18C.1/18C.3). Keyed to ledger_id,
-- not user_id -- unlike soi_reminder_optins (which always has a
-- signed-in owner, since formation purchase requires sign-in), a
-- roommate opting in here typically has no account at all, so the
-- row has to be reachable with only the ledger's token, the same way
-- document_signatures rows are reachable with only a share token.
-- ---------------------------------------------------------------
create table public.roommate_rent_reminder_optins (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.roommate_ledgers(id) on delete cascade,
  roommate_name text not null,
  reminder_email text not null check (reminder_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Not derivable from roommate_agreement's own fields (no due-day
  -- field exists there) -- collected fresh at opt-in time, the same
  -- way soi_reminder_optins.formation_date is collected fresh rather
  -- than assumed (see that migration's own comment). Bounded to 1-28
  -- so "due day N" is unambiguous in every month, same reasoning
  -- send-rent-reminders/index.ts's own header explains for not
  -- supporting the 29th-31st.
  rent_due_day integer not null check (rent_due_day between 1 and 28),
  -- Dedup column: 'YYYY-MM' of the last month a reminder was actually
  -- sent for. A month string, not a timestamp, because the rule this
  -- feature needs is "at most one reminder per calendar month," not
  -- "at most one reminder per N days" -- the same reason
  -- soi_reminder_optins uses two fixed sent-at columns for its two
  -- fixed reminders rather than a generic "last sent" timestamp, just
  -- adapted to a recurring-monthly rather than a one-time reminder.
  last_reminder_sent_for_month text,
  check (last_reminder_sent_for_month is null or last_reminder_sent_for_month ~ '^\d{4}-\d{2}$'),
  -- Same one-way opt-out semantics as soi_reminder_optins/
  -- document_shares' own unsubscribe columns: set once by
  -- unsubscribe-rent-reminder (token-only, no session), never cleared,
  -- no resubscribe flow.
  unsubscribed_at timestamptz,
  unsubscribe_token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index roommate_rent_reminder_optins_ledger_id_idx on public.roommate_rent_reminder_optins(ledger_id);
-- What send-rent-reminders actually scans every run, mirroring
-- soi_reminder_optins_pending_idx exactly.
create index roommate_rent_reminder_optins_pending_idx on public.roommate_rent_reminder_optins(ledger_id)
  where unsubscribed_at is null;

alter table public.roommate_rent_reminder_optins enable row level security;
create policy "Owners can view reminder opt-ins on their own roommate ledgers" on public.roommate_rent_reminder_optins
  for select using (exists (
    select 1 from public.roommate_ledgers l where l.id = ledger_id and l.owner_id = (select auth.uid())
  ));
-- No insert/update/delete policy for any client, owner included --
-- same reasoning as roommate_ledger_entries/roommate_ledger_payments
-- above: opting in, unsubscribing, and the cron-driven
-- last_reminder_sent_for_month update are each written by exactly one
-- edge function (roommate-ledger-update, unsubscribe-rent-reminder,
-- send-rent-reminders respectively), all three with the service-role
-- key, all three after their own token/cron-secret check -- a client
-- can never silently mark its own reminder "sent" or "unsubscribed" by
-- writing the row directly, the same guarantee soi_reminder_optins'
-- own migration comment describes for its own reminder columns.

drop trigger if exists roommate_rent_reminder_optins_set_updated_at on public.roommate_rent_reminder_optins;
create trigger roommate_rent_reminder_optins_set_updated_at before update on public.roommate_rent_reminder_optins
  for each row execute function public.set_updated_at();
