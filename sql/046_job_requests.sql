-- =====================================================================
-- PFBS Proposal Desk — update 046: Job requests (Oscar 12/8)
--   "Charlie Booth asked to have his lobby windows cleaned. I can coordinate a date, but I can't add it to the schedule:
--    I don't have the proposal number, job number or pricing." The scheduler sends a request with what he has
--   (client, email, property, address, scope, wanted date, notes); the office answers in the same request, links the
--   proposal / job (or makes one), and the request shows on both people's to-do until it's done.
--   Nothing is deleted: a request is closed (Done) or Cancelled.
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to run twice. Needs update 045 first.
-- =====================================================================
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'save_crew') then
    raise exception 'Run updates 007 to 045 first, then run this one again.';
  end if;
end $$;

create table if not exists public.job_requests (
  id           bigserial primary key,
  at           timestamptz not null default now(),
  by_email     text not null default public.my_email(),
  by_name      text default public.my_name(),
  client       text,
  client_email text,
  property     text,
  address      text,
  scope        text,
  want_date    date,
  notes        text,
  num          text,                                    -- the proposal / job it belongs to, once known
  status       text not null default 'Requested' check (status in ('Requested','Answered','Linked','Done','Cancelled')),
  waiting_on   text not null default 'office' check (waiting_on in ('office','requester','none')),
  thread       jsonb not null default '[]'::jsonb,     -- [{at, by, text}]
  updated_at   timestamptz not null default now(),
  updated_by   text,
  done_at      timestamptz
);
create index if not exists job_requests_open_idx on public.job_requests(status, waiting_on);

create or replace function public.job_requests_stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now(); new.updated_by := public.my_name();
  if tg_op = 'UPDATE' then new.by_email := old.by_email; new.by_name := old.by_name; new.at := old.at; end if;   -- who asked never changes
  if new.status in ('Done','Cancelled') and new.done_at is null then new.done_at := now(); new.waiting_on := 'none'; end if;
  if new.status not in ('Done','Cancelled') then new.done_at := null; end if;
  return new;
end $$;
drop trigger if exists job_requests_stamp on public.job_requests;
create trigger job_requests_stamp before insert or update on public.job_requests for each row execute function public.job_requests_stamp();

alter table public.job_requests enable row level security;
drop policy if exists jr_read   on public.job_requests;
drop policy if exists jr_insert on public.job_requests;
drop policy if exists jr_update on public.job_requests;
-- the person who asked, and the office (Owner, Admin, Senior Estimator, Estimator) see and answer them
create policy jr_read   on public.job_requests for select using (public.my_role() in ('Owner','Admin','Senior Estimator','Estimator') or by_email = public.my_email());
create policy jr_insert on public.job_requests for insert with check (public.my_role() is not null and by_email = public.my_email());
create policy jr_update on public.job_requests for update
  using (public.my_role() in ('Owner','Admin','Senior Estimator','Estimator') or by_email = public.my_email())
  with check (public.my_role() in ('Owner','Admin','Senior Estimator','Estimator') or by_email = public.my_email());
grant select, insert, update on public.job_requests to authenticated;
grant usage, select on sequence public.job_requests_id_seq to authenticated;
