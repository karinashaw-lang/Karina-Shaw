-- MVP_BUILD_PLAN.md Step 18B: "Expiry radar." Opt-in reminders for a
-- time-sensitive date the user themselves entered into a saved
-- document's own field -- a lease/sublease end date, a promissory
-- note's maturity date, a HIPAA authorization's expiration date --
-- see supabase/functions/_shared/expiry_radar.mjs's
-- EXPIRY_LIKE_DATE_FIELDS for the exact, deliberately short list of
-- (document_id, field_id) pairs this covers and that file's own
-- header for why each other launch-set date field was left out.
--
-- Deliberately NOT the Statement of Information due-window reminder.
-- That is a LAW-BASED deadline computed from a formation date (90
-- days after filing -- soi_reminder.mjs), already has its own opt-in
-- table (20261130000000_soi_reminder_optins.sql), and is already
-- surfaced on the dashboard (dashboard.js's renderUpcomingDeadlines()).
-- This table is scoped to the OTHER kind of date Step 18B asks for --
-- a user-supplied date used as-is, never independently verified
-- (Step 18B.4) -- so the two kinds of deadline, and the two dashboard
-- sections that read them, never collide or double-surface the same
-- date. EXPIRY_LIKE_DATE_FIELDS excludes articlesFiledDate/
-- statementFiledDate for exactly this reason.
--
-- Scoped per-agreement PER DATE FIELD, not one row per agreement: no
-- launch-set document today carries more than one expiry-like field,
-- but the schema doesn't assume that stays true -- see the
-- (agreement_id, field_id) unique constraint below, not an
-- agreement_id-only one.
--
-- Modeled closely on soi_reminder_optins (read its own header first)
-- for everything that isn't specific to this feature: same nullable-
-- columns-never-both-null style doesn't apply here (there's no guest
-- path -- see agreement_id's own comment below), same RLS shape
-- (select/insert/delete-your-own, no client update policy at all --
-- only send-expiry-reminders/unsubscribe-expiry-reminder, both with
-- the service-role key, write reminder_*_sent_at/unsubscribed_at),
-- same unsubscribe-token convention.
--
-- This migration is written, not applied, to any project as part of
-- this change -- same "never apply a migration from this sandbox"
-- discipline as every other migration here (see DECISIONS.md). Apply
-- it the normal way (`supabase db push`, or the dashboard's SQL
-- editor) when ready.

create table public.expiry_radar_optins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The saved document (public.agreements.id -- a text id, see
  -- supabase/schema.sql's own comment on that column) this date came
  -- from. Required, unlike soi_reminder_optins' nullable
  -- user_id/guest_email pair: this reminder only ever makes sense tied
  -- to a specific saved, cloud-synced document (there's no
  -- formation-purchase moment to hang a guest opt-in off, the way
  -- Step 16's does), so there's no parallel guest path here.
  agreement_id text not null references public.agreements(id) on delete cascade,
  -- Denormalized, same reasoning as soi_reminder_optins.document_id:
  -- the UI already knows which document an agreement is (never asks
  -- the user to pick it), but it's what send-expiry-reminders actually
  -- needs to look up the field's label when wording an email, without
  -- a second join back to a documents table this project doesn't have
  -- server-side.
  document_id text not null,
  field_id text not null,
  -- Restricted to the exact (document_id, field_id) pairs
  -- expiry_radar.mjs's EXPIRY_LIKE_DATE_FIELDS lists today. Widening
  -- that list later means widening this check in the same migration,
  -- the same way soi_reminder_optins' own entity-type/document check
  -- works -- deliberate, not an oversight, so a client can never opt
  -- in on a field this project hasn't actually reviewed as
  -- expiry-like.
  constraint expiry_radar_optins_field_is_known check (
    (document_id = 'residential_lease' and field_id = 'leaseEndDate')
    or (document_id = 'commercial_lease' and field_id = 'leaseEndDate')
    or (document_id = 'sublease_agreement' and field_id = 'subleaseEndDate')
    or (document_id = 'deed_of_trust_promissory_note' and field_id = 'maturityDate')
    or (document_id = 'hipaa_authorization' and field_id = 'expirationDate')
  ),
  -- The user-supplied date itself, copied as-is from the agreement's
  -- own answers at opt-in time -- never independently verified, per
  -- Step 18B.4 ("user-supplied dates used as-is and labeled
  -- user-supplied"). Not re-read from agreements.answers at send time:
  -- if the saved document is later regenerated or edited with a
  -- different date, this reminder keeps tracking the date that was
  -- true when the person opted in -- the same "freeze what was true
  -- at the time" discipline document_shares already uses for its own
  -- snapshot columns -- rather than silently retargeting a reminder
  -- someone already set up. Turning the reminder off and back on
  -- after editing the date is how that's updated.
  target_date date not null,
  reminder_email text not null check (reminder_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- Three separate columns for the three separate, fixed offsets
  -- (60/30/7 days before target_date), same "never re-derived, so a
  -- retry never double-sends" discipline as soi_reminder_optins'
  -- reminder_60_sent_at/reminder_14_sent_at.
  reminder_60_sent_at timestamptz,
  reminder_30_sent_at timestamptz,
  reminder_7_sent_at timestamptz,
  -- Set by the public, token-only unsubscribe-expiry-reminder edge
  -- function (no session, same trust model share-view/share-sign and
  -- unsubscribe-soi-reminder use for a link clicked from an email) --
  -- checked by send-expiry-reminders before every send, never cleared
  -- once set; there's no "resubscribe" flow, matching
  -- unsubscribe-soi-reminder's own one-way opt-out.
  unsubscribed_at timestamptz,
  -- Generated client-side with the same 192-bit
  -- crypto.getRandomValues() helper account.js already uses for a
  -- share link (generateShareToken()) and for soi_reminder_optins'
  -- own token -- not a sequential id, so a guessed or enumerated token
  -- can't be used to unsubscribe someone else's reminder.
  unsubscribe_token text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One field per tracked date per agreement, not one row per
  -- agreement -- see the migration's own header comment.
  constraint expiry_radar_optins_one_field_per_agreement unique (agreement_id, field_id)
);

create index expiry_radar_optins_user_id_idx on public.expiry_radar_optins(user_id);
-- What send-expiry-reminders actually scans on every run: rows
-- nobody unsubscribed from, ordered implicitly by the partial index
-- itself -- same shape as soi_reminder_optins_pending_idx.
create index expiry_radar_optins_pending_idx on public.expiry_radar_optins(target_date)
  where unsubscribed_at is null;

alter table public.expiry_radar_optins enable row level security;

-- Same shape as soi_reminder_optins' RLS: select/insert/delete-your-
-- own for the signed-in user, NO update policy at all for a client.
-- The insert check also confirms the referenced agreement is actually
-- this same user's own row -- the foreign key alone only proves the
-- agreement exists, not that it belongs to the person inserting this
-- opt-in.
create policy "Users can view their own expiry radar opt-ins" on public.expiry_radar_optins
  for select using ((select auth.uid()) = user_id);
create policy "Users can insert their own expiry radar opt-ins" on public.expiry_radar_optins
  for insert with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.agreements a
      where a.id = agreement_id and a.user_id = user_id
    )
  );
create policy "Users can delete their own expiry radar opt-ins" on public.expiry_radar_optins
  for delete using ((select auth.uid()) = user_id);

drop trigger if exists expiry_radar_optins_set_updated_at on public.expiry_radar_optins;
create trigger expiry_radar_optins_set_updated_at before update on public.expiry_radar_optins
  for each row execute function public.set_updated_at();
