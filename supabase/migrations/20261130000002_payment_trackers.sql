-- MVP_BUILD_PLAN.md Step 18A: "Who-owes-me tracker (glue)." Opt-in
-- payment tracking for the two launch-set documents that carry a
-- payment arrangement between two named parties:
-- promissory_note_between_individuals (lenderName/borrowerName,
-- principalAmount, dueDate) and freelance_service_agreement
-- (hiringPartyName/contractorName, contractPrice). The document's
-- owner -- whoever generated and saved it -- is the one being paid,
-- per the step's own framing ("the payee marks payments received"),
-- so every row here belongs to that person, the same "payee" role
-- agreements.user_id already implies for these two documents.
--
-- WHY NO PARSED SCHEDULE (see DECISIONS.md for the full entry): the
-- step asks for a schedule "parsed from the user's own field values
-- (dates + amounts only, no inference about legal meaning)," but
-- neither document stores a structured installment schedule --
-- repaymentTerms and paymentSchedule are both free-text `longtext`
-- fields (data/documents.json), prose like "12 equal monthly
-- installments of $433.34, beginning January 1, 2027" or "50%
-- deposit on signing, 50% on delivery." Turning that prose into
-- amounts and dates algorithmically would be inference about what
-- the text means, not extraction of a value that's already
-- structured -- exactly what Step 18A's own parenthetical rules out.
-- The conservative choice (Global Rule 15: real ambiguity, most
-- conservative option, logged) is to never parse that field at all.
-- Instead, the opt-in flow (account.js's renderPaymentTrackerOptIn())
-- shows a small structured form -- how many payments, amount per
-- payment, due dates -- SEEDED with defaults computed from the
-- document's own genuinely structured fields (principalAmount/
-- dueDate, or contractPrice) via
-- supabase/functions/_shared/payment_tracker.mjs's
-- seedPaymentSchedule(), and the person confirms or edits every row
-- before anything is saved. Every number this table ends up holding
-- is therefore still "the user's own field values" -- entered once,
-- structured, at the point they opt in -- never parsed back out of
-- prose, and never a legal inference (nothing here says what missing
-- a payment means).
--
-- This migration is written, not applied, to any project as part of
-- this change -- see MVP_BUILD_PLAN.md Step 18A's own instructions
-- and DECISIONS.md's "never apply a migration from this sandbox"
-- discipline. Apply it the normal way (`supabase db push`, or the
-- dashboard's SQL editor) when ready.

create table public.payment_trackers (
  id uuid primary key default gen_random_uuid(),
  -- The payee: whoever owns the saved document. Requires the
  -- document to already be cloud-synced (agreements.id) -- same
  -- sign-in-and-save gate as the drift-alert opt-in checkbox and the
  -- SoI reminder opt-in, both of which also only ever appear once
  -- someone is signed in (see account.js's renderSoiReminderOptIn()
  -- and the comment on renderPaymentTrackerOptIn() below for why this
  -- one additionally needs the FK, not just the session).
  user_id uuid not null references auth.users(id) on delete cascade,
  agreement_id text not null references public.agreements(id) on delete cascade,
  -- Redundant with agreements.document_id (same "kept as its own
  -- column rather than derived at read time" reasoning
  -- soi_reminder_optins.entity_type already documents) -- what the
  -- reminder email and the dashboard section need to word things
  -- ("payment 3 of 6 for this promissory note...") without a join.
  document_id text not null check (document_id in ('promissory_note_between_individuals', 'freelance_service_agreement')),
  -- Purely informational display text copied from the document's own
  -- borrowerName/contractorName answer at opt-in time (never asked
  -- again, never inferred) -- who the payee is tracking payments
  -- from, shown on the dashboard and in reminder email subject lines.
  payer_name text not null,
  -- Optional, and the one genuinely new field this step adds beyond
  -- what the document already collects -- see DECISIONS.md. Neither
  -- document asks for the payer's email (only their name), so without
  -- this the "optional polite reminder to the payer" (Step 18A.3) has
  -- no address to send to. Nullable on purpose: tracking payments
  -- received works completely without it, same as drift alerts work
  -- without ever being turned on. Reminders are opted into
  -- separately (reminders_opted_in) so leaving this blank and later
  -- filling it in doesn't silently start emailing someone.
  payer_email text check (payer_email is null or payer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  reminders_opted_in boolean not null default false,
  constraint payment_trackers_reminders_need_payer_email check (
    not reminders_opted_in or payer_email is not null
  ),
  -- Same public, token-only unsubscribe trust model as
  -- soi_reminder_optins.unsubscribe_token -- the payer has no account
  -- and never signs in, so a clicked email link is the only way they
  -- can ever opt back out.
  unsubscribe_token text not null unique,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index payment_trackers_user_id_idx on public.payment_trackers(user_id);
create index payment_trackers_agreement_id_idx on public.payment_trackers(agreement_id);
-- What send-payment-reminders actually scans on every run.
create index payment_trackers_reminder_pending_idx on public.payment_trackers(id)
  where reminders_opted_in and unsubscribed_at is null;

alter table public.payment_trackers enable row level security;

create policy "Users can view their own payment trackers" on public.payment_trackers
  for select using ((select auth.uid()) = user_id);
create policy "Users can insert their own payment trackers" on public.payment_trackers
  for insert with check ((select auth.uid()) = user_id);
-- The payee can edit their own tracker's reminder opt-in/email
-- (the "mark payments received" action lives on payment_schedule_items
-- below, not here) -- unsubscribed_at is also written this way, by
-- the payee turning reminders back off from the account screen, same
-- as drift_alert_opted_in; the payer's own token-based unsubscribe
-- link instead goes through unsubscribe-payment-reminder with the
-- service-role key, the same split soi_reminder_optins already draws
-- for the identical reason (a public link has no session to check
-- auth.uid() against).
create policy "Users can update their own payment trackers" on public.payment_trackers
  for update using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their own payment trackers" on public.payment_trackers
  for delete using ((select auth.uid()) = user_id);

drop trigger if exists payment_trackers_set_updated_at on public.payment_trackers;
create trigger payment_trackers_set_updated_at before update on public.payment_trackers
  for each row execute function public.set_updated_at();

-- One row per installment. A child table, not a jsonb column on the
-- tracker, so "the payee marks payments received" (Step 18A.2) is a
-- single-row update under ordinary RLS from the client (account.js-
-- style, no edge function -- see dashboard.js's
-- markPaymentScheduleItemPaid()) rather than a read-modify-write of a
-- whole jsonb array, which would risk clobbering a concurrent update
-- from another signed-in device.
create table public.payment_schedule_items (
  id uuid primary key default gen_random_uuid(),
  -- Denormalized from the parent tracker, same convention
  -- document_versions.user_id/order_items.user_id already use, so
  -- this table's RLS never needs a join to payment_trackers to decide
  -- who may read or write a row.
  user_id uuid not null references auth.users(id) on delete cascade,
  tracker_id uuid not null references public.payment_trackers(id) on delete cascade,
  installment_number integer not null check (installment_number > 0),
  amount_cents integer not null check (amount_cents >= 0),
  due_date date not null,
  -- Set together, by the one client-side mark-paid action -- never
  -- independently, and never unset again (marking a payment received
  -- is one-way, same as every other "sent"/"signed" timestamp in this
  -- schema; a mistaken mark-paid is corrected by deleting and
  -- re-adding the tracker, not by this table growing an "unmark"
  -- path).
  paid boolean not null default false,
  paid_at timestamptz,
  constraint payment_schedule_items_paid_at_matches_paid check (
    (paid and paid_at is not null) or (not paid and paid_at is null)
  ),
  -- Set once the Step 18A.3 reminder for THIS installment has been
  -- sent, so send-payment-reminders never double-sends for the same
  -- due date on its next run (same discipline as
  -- soi_reminder_optins.reminder_60_sent_at /
  -- agreements.last_drift_alert_hash).
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tracker_id, installment_number)
);

create index payment_schedule_items_tracker_id_idx on public.payment_schedule_items(tracker_id);
create index payment_schedule_items_user_id_idx on public.payment_schedule_items(user_id);
-- What send-payment-reminders actually scans on every run: unpaid
-- installments with no reminder sent yet, on a tracker that's opted
-- in and not unsubscribed -- the join to payment_trackers happens in
-- that function's own query, this index just narrows this table's
-- side of it first.
create index payment_schedule_items_unsent_idx on public.payment_schedule_items(due_date)
  where not paid and reminder_sent_at is null;

alter table public.payment_schedule_items enable row level security;

create policy "Users can view their own payment schedule items" on public.payment_schedule_items
  for select using ((select auth.uid()) = user_id);
create policy "Users can insert their own payment schedule items" on public.payment_schedule_items
  for insert with check ((select auth.uid()) = user_id);
-- The one and only client write this policy needs to allow: the payee
-- marking (or, for a correction, editing before any export) their own
-- installment's paid/paid_at -- reminder_sent_at is written only by
-- send-payment-reminders with the service-role key (RLS bypassed
-- entirely, same as every other cron-set sent-at column in this
-- schema), never by this policy's own client path.
create policy "Users can update their own payment schedule items" on public.payment_schedule_items
  for update using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete their own payment schedule items" on public.payment_schedule_items
  for delete using ((select auth.uid()) = user_id);

-- No "completed" column anywhere on payment_trackers. Whether a
-- schedule is paid off is computed, every time, from whether every
-- one of its payment_schedule_items rows has paid = true -- the same
-- "derive it from real rows instead of storing a flag that could
-- drift out of sync with them" discipline agreements.last_drift_alert_hash
-- and document_shares.first_viewed_at already follow, just taken one
-- step further here since the real rows needed for the computation
-- already exist in this same table, nothing extra to store. See
-- supabase/functions/_shared/payment_tracker.mjs's summarizeSchedule()
-- for the one place that computed paid/remaining/next-due/completed
-- logic lives, reused by both the dashboard and the reminder
-- function. Rows are never deleted when a schedule completes --
-- "record stays in history" (Step 18A.4) is satisfied by simply never
-- running a delete for that reason; a person can still remove a
-- tracker outright with the delete policy above, same as removing a
-- saved document entirely, but completion itself deletes nothing.
