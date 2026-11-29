-- MVP_BUILD_PLAN.md Step 16: "Statement of Information reminder."
-- At formation purchase, offer an OPT-IN reminder for the entity's
-- initial Statement of Information filing. Collects ONLY what the
-- plan allows -- entity type, formation date, reminder email --
-- nothing else (no name, no address, no phone number).
--
-- The due-date rule this table's rows feed into is NOT derived here or
-- re-researched: it's the same rule already verified elsewhere in this
-- corpus -- data/clauses.json's `soi_filing_deadlines` clause
-- (checkedDate 2026-09-02, Cal. Corp. Code SS 1502(a)/(d) for
-- corporations and SS 17702.09(a)/(c) for LLCs: an initial Statement of
-- Information is due within 90 days of the entity's formation articles
-- being filed, for both entity types) -- and already encoded as a
-- computed reminder in filing/next_steps.json's
-- `llc_soi_initial_filing`/`articlesinc_soi_initial_filing` steps. The
-- actual day-math lives in one place,
-- supabase/functions/_shared/soi_reminder.mjs, imported by the
-- send-soi-reminders edge function at send time -- this table stores
-- only the two raw inputs that rule needs (entity_type,
-- formation_date), not a precomputed due date, so there is nothing
-- here that can drift out of sync with the rule if it's ever
-- rechecked.
--
-- This migration is written, not applied, to any project as part of
-- this change -- see MVP_BUILD_PLAN.md Step 16's own instructions and
-- DECISIONS.md for this project's "never apply a migration from this
-- sandbox" discipline. Apply it the normal way (`supabase db push`,
-- or the dashboard's SQL editor) when ready.

create table public.soi_reminder_optins (
  id uuid primary key default gen_random_uuid(),
  -- Both nullable, but never both null (see the check constraint
  -- below) -- same "user id or guest email" shape the plan asks for.
  -- Today's actual purchase flow (create-checkout-session) requires a
  -- signed-in session before a formation document can be bought, so
  -- user_id is what every real row will carry; guest_email is kept
  -- for the same reason feedback.user_id is nullable (Phase 2.2's
  -- "anonymous feedback" baseline migration) -- a straightforward
  -- extension point if a guest checkout is ever added, not a path
  -- this project's UI writes to today.
  user_id uuid references auth.users(id) on delete cascade,
  guest_email text,
  -- Which formation document this opt-in follows from. Deliberately
  -- restricted to the two real CA entity-formation documents this
  -- corpus's launch set has (data/documents.json) -- the two
  -- documents whose own `articlesFiledDate` field already feeds the
  -- parallel filing/next_steps.json reminder at the 90-day initial
  -- filing. Not statement_of_information itself: that document is
  -- where this project's SoI *content* and due-date citations were
  -- researched (data/clauses.json), but Step 16's opt-in point is
  -- "at formation purchase," before that first statement exists.
  document_id text not null check (document_id in ('llc_articles_of_organization', 'articles_of_incorporation')),
  -- Redundant with document_id in today's UI (app.js/account.js set it
  -- from which of the two documents the opt-in came from, never asks
  -- the user to pick it) but kept as its own column rather than
  -- derived at read time, since it's what send-soi-reminders actually
  -- needs to pick the right one of the rule's two citations (annual
  -- vs. biennial recurring cadence, corporation vs. LLC) when wording
  -- an email -- see soi_reminder.mjs's SOI_ENTITY_CITATIONS.
  entity_type text not null check (entity_type in ('llc', 'corporation')),
  constraint soi_reminder_optins_entity_type_matches_document check (
    (document_id = 'llc_articles_of_organization' and entity_type = 'llc')
    or (document_id = 'articles_of_incorporation' and entity_type = 'corporation')
  ),
  -- The one date the 90-day initial-filing rule needs. Not
  -- necessarily "today" -- someone can buy a formation document
  -- template to prepare articles they haven't filed yet, or ones a
  -- Secretary of State accepted some days ago, so this is collected
  -- fresh in the opt-in prompt (prefilled from the document's own
  -- articlesFiledDate answer when the person already entered one),
  -- never assumed to be the purchase date.
  formation_date date not null,
  -- Deliberately separate from the account's own sign-in email -- the
  -- plan's "reminder email" is its own field, which this table takes
  -- literally. send-soi-reminders sends here, not to auth.users.email.
  reminder_email text not null check (reminder_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Each set once that specific reminder is actually sent -- same
  -- "set once, never re-derived, so a retry never double-sends"
  -- discipline as entitlements.review_requested_at
  -- (send-review-requests' own migration comment). Two separate
  -- columns, not a count or a single "last sent," because the two
  -- reminders are at fixed, different offsets (60 days and 14 days
  -- before the due date) and either can legitimately be sent without
  -- the other already having been (e.g. an opt-in created only 20
  -- days before the due date skips straight to the 14-day reminder).
  reminder_60_sent_at timestamptz,
  reminder_14_sent_at timestamptz,
  -- Set by the public, token-only unsubscribe-soi-reminder edge
  -- function (no session, same trust model share-view/share-sign use
  -- for a link clicked from an email) -- checked by send-soi-reminders
  -- before every send, never cleared once set; there's no "resubscribe"
  -- flow, matching send-review-requests' own one-way opt-out.
  unsubscribed_at timestamptz,
  -- Generated client-side with the same 192-bit
  -- crypto.getRandomValues() helper account.js's share-link token
  -- already uses (generateShareToken()) -- not a sequential id, so a
  -- guessed or enumerated token can't be used to unsubscribe someone
  -- else's reminder.
  unsubscribe_token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint soi_reminder_optins_user_or_guest check (user_id is not null or guest_email is not null)
);

create index soi_reminder_optins_user_id_idx on public.soi_reminder_optins(user_id);
-- What send-soi-reminders actually scans on every run: rows nobody
-- unsubscribed from, ordered implicitly by the partial index itself.
create index soi_reminder_optins_pending_idx on public.soi_reminder_optins(formation_date)
  where unsubscribed_at is null;

alter table public.soi_reminder_optins enable row level security;

-- Same shape as entitlements' RLS (20261113000000_entitlements.sql):
-- select/insert-your-own for the signed-in user, NO update policy at
-- all for a client (only send-soi-reminders and
-- unsubscribe-soi-reminder write reminder_*_sent_at/unsubscribed_at,
-- both with the service-role key, after their own token/cron checks --
-- a client can never silently mark its own reminder "sent" or
-- "unsubscribed" by writing the row directly). Delete-your-own is
-- offered too, matching document_versions' "a user can remove their
-- own data outright" convention, so turning this off from the account
-- screen doesn't need its own edge function.
create policy "Users can view their own SOI reminder opt-ins" on public.soi_reminder_optins
  for select using ((select auth.uid()) = user_id);
create policy "Users can insert their own SOI reminder opt-ins" on public.soi_reminder_optins
  for insert with check ((select auth.uid()) = user_id);
create policy "Users can delete their own SOI reminder opt-ins" on public.soi_reminder_optins
  for delete using ((select auth.uid()) = user_id);

drop trigger if exists soi_reminder_optins_set_updated_at on public.soi_reminder_optins;
create trigger soi_reminder_optins_set_updated_at before update on public.soi_reminder_optins
  for each row execute function public.set_updated_at();
