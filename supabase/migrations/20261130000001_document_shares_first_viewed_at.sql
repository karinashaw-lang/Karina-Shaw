-- MVP_BUILD_PLAN.md Step 17: "signature/viewed notifications." Adds
-- the one column needed to email the share's owner the first time a
-- recipient opens the link, exactly once per link ever, no matter
-- how many times it's reopened afterward ("repeat views don't spam,"
-- Step 17's own acceptance line).
--
-- Signing gets no equivalent column. public.document_signatures
-- already enforces at most one signature per share_id -- not at the
-- database level, but at the application level, in
-- share-sign/index.ts's own pre-insert check ("This document has
-- already been signed" -> 409 -- see that function's header) -- so
-- every signature insert that actually succeeds is, by construction,
-- the first and only one for that share. A "signed" notification is
-- therefore already naturally one-shot with nothing new to track.
--
-- share-view/index.ts claims this column ATOMICALLY -- an
-- `update ... where first_viewed_at is null ... returning id`, not a
-- plain read-then-write -- before it ever attempts to send the email.
-- That's the opposite order from send-review-requests/
-- send-soi-reminders/send-drift-alerts, which each mark their own
-- sent-at column only AFTER a successful send (so a failed send gets
-- retried on the next scheduled run). Those three are cron-driven
-- batch jobs with a next run to retry on; share-view has no scheduled
-- retry at all -- it only ever runs once per actual page load -- so a
-- plain read-then-write here would leave a real race: two
-- near-simultaneous opens of the same brand-new link (a double
-- page-load, a prefetch) could both read first_viewed_at as null and
-- both send the email. Claiming the column first, atomically, and
-- only then attempting to send, is what actually guarantees at most
-- one send per link -- a send that then fails is logged loudly and
-- not retried, same discipline as the other three functions, just a
-- missed notification instead of a possible duplicate, which is the
-- trade "repeat views don't spam" actually asks for.
--
-- This migration is written, not applied, to any project as part of
-- this change -- see MVP_BUILD_PLAN.md Step 17's own instructions and
-- DECISIONS.md's "never apply a migration from this sandbox"
-- discipline. Apply it the normal way (`supabase db push`, or the
-- dashboard's SQL editor) when ready.

alter table public.document_shares
  add column if not exists first_viewed_at timestamptz;

comment on column public.document_shares.first_viewed_at is
  'Set exactly once, by share-view/index.ts, the first time this link is opened by a recipient. Drives the one-time "your document was viewed" email to the share''s owner (MVP_BUILD_PLAN.md Step 17) and, with document_signatures, the per-share sent/viewed/signed status an account dashboard reads. Never cleared or re-set once written.';

-- No RLS policy change needed: the existing "Owners can view their
-- own shares" select policy (baseline migration) already covers every
-- column on the row, this one included, and only share-view/
-- share-sign (service role key, RLS bypassed entirely) ever write to
-- document_shares after the owner's own initial insert -- same as
-- every other owner-opaque column already on this table
-- (clause_snapshots, corpus_version, etc.).
