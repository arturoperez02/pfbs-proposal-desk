-- =====================================================================
-- PFBS Proposal Desk — update 045: the Admin can add and edit technicians (Arturo 11/24: "I need Oscar to be able to add technicians")
--   The Crew list (Settings → Crew) lives in Settings, which only the Owner can save. save_crew(crew, skills)
--   saves just the Crew list and its capabilities, nothing else in Settings. Owner or Admin.
--   Every change shows in Settings → Change log (the settings trigger logs it, with who did it).
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to run twice. Needs update 043 first.
-- =====================================================================
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'add_price_book') then
    raise exception 'Run updates 007 to 044 first, then run this one again.';
  end if;
end $$;

create or replace function public.save_crew(crew jsonb, skills jsonb default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  who text := coalesce(nullif(public.my_name(),''), 'Office');
  it jsonb; n int := 0;
begin
  if coalesce(public.my_role(),'') not in ('Owner','Admin') then raise exception 'Only the owner or admin can change the crew.'; end if;
  if jsonb_typeof(crew) <> 'array' then raise exception 'crew must be a list'; end if;
  if skills is not null and jsonb_typeof(skills) <> 'array' then raise exception 'skills must be a list'; end if;
  for it in select * from jsonb_array_elements(crew) loop
    if jsonb_typeof(it) <> 'array' or coalesce(trim(it->>0),'') = '' then raise exception 'Every tech needs a name.'; end if;
    n := n + 1;
  end loop;
  perform 1 from public.settings where id = 1 for update;
  if not found then raise exception 'Settings are missing.'; end if;
  update public.settings
     set data = case when skills is null then jsonb_set(coalesce(data,'{}'::jsonb), '{crew}', crew)
                     else jsonb_set(jsonb_set(coalesce(data,'{}'::jsonb), '{crew}', crew), '{skillOptions}', skills) end,
         updated_at = now(), updated_by = who
   where id = 1;
  return n;
end $$;
grant execute on function public.save_crew(jsonb, jsonb) to authenticated;
notify pgrst, 'reload schema';
