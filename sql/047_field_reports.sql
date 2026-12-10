-- =====================================================================
-- PFBS Proposal Desk — update 047: WhatsApp field reports (Arturo 12/9)
--   Rigo sends Spanish voice notes / texts / photos on WhatsApp to "PFBS Operaciones". The Edge Function
--   whatsapp-webhook transcribes, translates and matches them to a job, asks in Spanish for what's missing,
--   saves an INTERNAL field report on the job and emails it to operations.
--   wa_senders     the allowlist (only these phones are read; everything else is ignored, nothing stored)
--   wa_messages    one row per WhatsApp message id (no duplicates) + what was done with it
--   field_reports  one per conversation: job, transcript, English report, urgent, missing fields, audio / photos
--   storage bucket field-reports (private): the audio and photos
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to run twice. Needs update 046 first.
-- =====================================================================
do $$ begin
  if to_regclass('public.job_requests') is null then
    raise exception 'Run updates 007 to 046 first, then run this one again.';
  end if;
end $$;

create table if not exists public.wa_senders (
  phone      text primary key,                      -- digits only, with country code: 16504828603
  name       text not null,
  crew_name  text,                                  -- the name in Settings → Crew (matches visits.techs / supervisor)
  active     boolean not null default true,
  added_at   timestamptz not null default now(),
  added_by   text default public.my_name()
);

create table if not exists public.field_reports (
  id            uuid primary key default gen_random_uuid(),
  sender_phone  text not null,
  sender_name   text,
  crew_name     text,
  status        text not null default 'collecting' check (status in ('collecting','final')),
  num           text references public.proposals(num) on update cascade on delete set null,
  job_no        text,
  visit_id      uuid references public.visits(id) on delete set null,
  work_date     date,
  started_at    timestamptz not null default now(),
  last_msg_at   timestamptz not null default now(),
  due_at        timestamptz,                         -- finalize after this if no new message
  finalized_at  timestamptz,
  transcript_es text not null default '',            -- everything Rigo said / typed, in Spanish, in order
  report        jsonb not null default '{}'::jsonb,   -- the structured English report (see whatsapp-webhook)
  urgent        boolean not null default false,
  missing       text[] not null default '{}',
  asked         text[] not null default '{}',         -- follow-up questions already asked (one at a time, never twice)
  pending_q     text,                                 -- the question we're waiting on
  candidate_num text,                                 -- "¿Es el trabajo #…?" waiting for sí / no
  audio_paths   text[] not null default '{}',
  photo_paths   text[] not null default '{}',
  emailed_at    timestamptz,
  email_to      text[],
  email_error   text,
  hours_applied_at timestamptz,                       -- the office put these hours on the job's hours card
  leads_done_at timestamptz,                          -- Arturo handled the client requests heard on site
  seen_at       timestamptz,
  seen_by       text,
  updated_at    timestamptz not null default now()
);
create index if not exists field_reports_num_idx on public.field_reports(num);
create index if not exists field_reports_open_idx on public.field_reports(status, due_at);
create index if not exists field_reports_sender_idx on public.field_reports(sender_phone, last_msg_at desc);

create table if not exists public.wa_messages (
  wa_id        text primary key,                      -- WhatsApp message id: the same id twice is ignored
  from_phone   text,
  kind         text,                                  -- audio / text / image / ignored / out
  received_at  timestamptz not null default now(),
  report_id    uuid references public.field_reports(id) on delete set null,
  body         text,                                  -- the text, the transcript, or what we sent back
  media_path   text,
  error        text
);
create index if not exists wa_messages_report_idx on public.wa_messages(report_id);

alter table public.wa_senders    enable row level security;
alter table public.field_reports enable row level security;
alter table public.wa_messages   enable row level security;
drop policy if exists was_read  on public.wa_senders;
drop policy if exists was_write on public.wa_senders;
drop policy if exists fr_read   on public.field_reports;
drop policy if exists fr_update on public.field_reports;
drop policy if exists wam_read  on public.wa_messages;
-- the office reads the reports; only the Owner / Admin manage who may send; the webhook writes with Supabase's own key
create policy was_read  on public.wa_senders for select using (public.my_role() in ('Owner','Admin'));
create policy was_write on public.wa_senders for all using (public.my_role() in ('Owner','Admin')) with check (public.my_role() in ('Owner','Admin'));
create policy fr_read   on public.field_reports for select using (public.my_role() in ('Owner','Admin','Senior Estimator','Estimator','Accountant'));
create policy fr_update on public.field_reports for update using (public.my_role() in ('Owner','Admin','Senior Estimator'))
  with check (public.my_role() in ('Owner','Admin','Senior Estimator'));
create policy wam_read  on public.wa_messages for select using (public.my_role() in ('Owner','Admin'));
grant select, insert, update, delete on public.wa_senders to authenticated;
grant select, update on public.field_reports to authenticated;
grant select on public.wa_messages to authenticated;

-- the office only changes these on a report (link a job, mark seen / hours used / leads handled); the rest is the webhook's
-- not security definer: current_user must be the caller (authenticated = a CRM user; service_role = the webhook)
create or replace function public.field_reports_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated','anon') then
    new.transcript_es := old.transcript_es; new.report := old.report; new.audio_paths := old.audio_paths; new.photo_paths := old.photo_paths;
    new.sender_phone := old.sender_phone; new.sender_name := old.sender_name; new.emailed_at := old.emailed_at; new.email_to := old.email_to;
    new.started_at := old.started_at; new.status := old.status; new.urgent := old.urgent;
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists field_reports_guard on public.field_reports;
create trigger field_reports_guard before update on public.field_reports for each row execute function public.field_reports_guard();

-- private bucket for the audio + photos; the office reads them (signed links), the webhook writes them
do $$ begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public) values ('field-reports', 'field-reports', false) on conflict (id) do nothing;
  end if;
end $$;
do $$ begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists fr_files_read on storage.objects;
    create policy fr_files_read on storage.objects for select
      using (bucket_id = 'field-reports' and public.my_role() in ('Owner','Admin','Senior Estimator','Estimator','Accountant'));
  end if;
end $$;
