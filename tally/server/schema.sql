-- Tally schema. The ledger is append-only and the database enforces it:
-- entries, resolutions and audit rows can never be updated or deleted.

create table if not exists members (
  id text primary key,
  name text not null,
  handle text not null unique,
  phone text unique,
  is_admin boolean not null default false,
  bot boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists groups (
  id text primary key,
  name text not null,
  invite_code text not null unique,
  commissioner_id text not null references members(id),
  created_at timestamptz not null default now()
);

create table if not exists group_members (
  group_id text not null references groups(id),
  member_id text not null references members(id),
  pos serial,
  joined_at timestamptz not null default now(),
  primary key (group_id, member_id)
);

create table if not exists day_calls (
  id text primary key,
  date text not null unique check (date ~ '^\d{4}-\d{2}-\d{2}$'),
  question text not null,
  opens_at timestamptz not null,
  resolves_at timestamptz not null,
  source_spec jsonb not null,
  feed_failure text
);

create table if not exists entries (
  day_call_id text not null references day_calls(id),
  member_id text not null references members(id),
  side text not null check (side in ('yes', 'no')),
  conf int not null check (conf between 50 and 99),
  reading text check (char_length(reading) <= 140),
  locked_at timestamptz not null,
  primary key (day_call_id, member_id)
);

create table if not exists resolutions (
  day_call_id text not null references day_calls(id),
  seq int not null,
  outcome text not null check (outcome in ('yes', 'no')),
  source text not null,
  feed text,
  evidence text not null,
  at timestamptz not null,
  actor text not null,
  reason text,
  primary key (day_call_id, seq)
);

create table if not exists appeals (
  day_call_id text not null references day_calls(id),
  seq int not null,
  member_id text not null references members(id),
  note text not null,
  at timestamptz not null,
  status text not null check (status in ('open', 'upheld', 'overturned')),
  primary key (day_call_id, seq)
);

create table if not exists audit (
  pos bigserial,
  id text primary key,
  at timestamptz not null,
  actor text not null,
  action text not null,
  day_call_id text not null,
  detail text not null
);

create table if not exists metrics (
  id bigserial primary key,
  kind text not null,
  member_id text not null,
  day_call_id text,
  target_id text,
  at timestamptz not null
);

create table if not exists otp (
  phone text primary key,
  code_hash text,
  expires_at timestamptz,
  attempts int not null default 0,
  sent_count int not null default 0,
  window_start timestamptz not null default now()
);

create table if not exists sessions (
  token_hash text primary key,
  member_id text not null references members(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists push_subs (
  endpoint text primary key,
  member_id text not null references members(id),
  keys jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists notifications (
  kind text not null,
  day_call_id text not null,
  member_id text not null,
  at timestamptz not null default now(),
  primary key (kind, day_call_id, member_id)
);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

create or replace function tally_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'tally ledger: % on % is not allowed (append-only)', tg_op, tg_table_name;
end $$;

create or replace function tally_freeze_question() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'tally ledger: day calls cannot be deleted';
  end if;
  if (old.question is distinct from new.question or old.source_spec is distinct from new.source_spec
      or old.date is distinct from new.date or old.opens_at is distinct from new.opens_at
      or old.resolves_at is distinct from new.resolves_at)
     and exists (select 1 from entries where day_call_id = old.id) then
    raise exception 'tally ledger: question % already has calls and is frozen', old.id;
  end if;
  return new;
end $$;

drop trigger if exists entries_append_only on entries;
create trigger entries_append_only before update or delete on entries
  for each row execute function tally_append_only();
drop trigger if exists resolutions_append_only on resolutions;
create trigger resolutions_append_only before update or delete on resolutions
  for each row execute function tally_append_only();
drop trigger if exists audit_append_only on audit;
create trigger audit_append_only before update or delete on audit
  for each row execute function tally_append_only();
drop trigger if exists day_calls_freeze on day_calls;
create trigger day_calls_freeze before update or delete on day_calls
  for each row execute function tally_freeze_question();
