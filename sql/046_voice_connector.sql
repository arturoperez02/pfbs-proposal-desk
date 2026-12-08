-- =====================================================================
-- PFBS Proposal Desk — update 046: voice connector (Arturo 12/8)
--   After a site walk, a salesperson talks to Claude (voice, hands-free). Claude looks the building up in the CRM
--   and saves a DRAFT proposal (status Estimating, no prices) for the estimator to price and review.
--   • connector_keys: one personal key per team member (only a hash is kept; the key itself is shown once)
--   • connector_key_new / connector_keys_list / connector_key_revoke: Owner or Admin
--   • vc_find / vc_property / vc_draft: what the Edge Function "crm-connector" calls with the key
--   The key sees only what that person sees in the CRM (estimators their own proposals, BD reps theirs, managers all),
--   never prices or money. Nothing is deleted; drafts are normal proposals marked "Drafted by voice".
-- Run once in Supabase: SQL Editor → New query → paste → Run. Safe to run twice. Needs 045.
-- =====================================================================
do $$ begin
  if to_regprocedure('public.save_crew(jsonb,jsonb)') is null then
    raise exception 'Run updates 001 to 045 first, then run this one again.';
  end if;
end $$;

create table if not exists public.connector_keys (
  id            bigserial primary key,
  email         text not null references public.team_members(email) on update cascade,
  label         text,
  key_hash      text not null unique,
  created_at    timestamptz not null default now(),
  created_by    text,
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  revoked_by    text
);
alter table public.connector_keys enable row level security;   -- no policies: only the functions below read it
revoke all on public.connector_keys from anon, authenticated;

create or replace function public.vc_hash(p text) returns text
language sql immutable as $$ select encode(sha256(convert_to(coalesce(p,''), 'UTF8')), 'hex') $$;

-- ---------- keys (Owner / Admin) --------------------------------------
create or replace function public.connector_key_new(p_email text, p_label text default null) returns text
language plpgsql security definer set search_path = public as $$
declare k text; m public.team_members;
begin
  if coalesce(public.my_role(),'') not in ('Owner','Admin') then raise exception 'Only the owner or admin can make connector keys.'; end if;
  select * into m from public.team_members where email = lower(trim(p_email)) and active;
  if m.email is null then raise exception 'No active team member with that email.'; end if;
  if m.role not in ('Owner','Admin','Senior Estimator','Estimator','BD Rep') then raise exception 'The % role cannot use the voice connector.', m.role; end if;
  k := 'pfvc_' || replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
  insert into public.connector_keys(email, label, key_hash, created_by) values (m.email, nullif(trim(p_label),''), public.vc_hash(k), public.my_name());
  insert into public.admin_log(by_name, area, item, new_value) values (public.my_name(), 'Team', m.email, 'Voice connector key made' || coalesce(' (' || nullif(trim(p_label),'') || ')', ''));
  return k;
end $$;

create or replace function public.connector_keys_list() returns table(id bigint, email text, name text, label text, created_at timestamptz, last_used_at timestamptz, revoked_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(public.my_role(),'') not in ('Owner','Admin') then raise exception 'Only the owner or admin can see connector keys.'; end if;
  return query select c.id, c.email, t.name, c.label, c.created_at, c.last_used_at, c.revoked_at
    from public.connector_keys c left join public.team_members t on t.email = c.email order by c.created_at desc;
end $$;

create or replace function public.connector_key_revoke(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(public.my_role(),'') not in ('Owner','Admin') then raise exception 'Only the owner or admin can turn off connector keys.'; end if;
  update public.connector_keys set revoked_at = now(), revoked_by = public.my_name() where id = p_id and revoked_at is null;
  if found then insert into public.admin_log(by_name, area, item, new_value)
    select public.my_name(), 'Team', email, 'Voice connector key turned off' from public.connector_keys where id = p_id; end if;
end $$;

-- ---------- who is calling --------------------------------------------
create or replace function public.vc_member(p_token text) returns public.team_members
language plpgsql security definer set search_path = public as $$
declare m public.team_members; kid bigint;
begin
  select c.id into kid from public.connector_keys c where c.key_hash = public.vc_hash(p_token) and c.revoked_at is null;
  if kid is null then raise exception 'Connector key not valid (turned off or mistyped).'; end if;
  select t.* into m from public.connector_keys c join public.team_members t on t.email = c.email where c.id = kid and t.active;
  if m.email is null then raise exception 'This person is no longer active in the CRM.'; end if;
  update public.connector_keys set last_used_at = now() where id = kid;
  return m;
end $$;
revoke all on function public.vc_member(text) from public, anon, authenticated;

-- the proposals this person may see (same rule as the CRM's pr_read)
create or replace function public.vc_can_see(m public.team_members, p public.proposals) returns boolean
language sql stable as $$
  select m.role in ('Owner','Admin','Senior Estimator')
      or (m.role = 'Estimator' and p.sent_by = m.name)
      or (m.role = 'BD Rep' and p.bd_rep = m.name)
$$;

-- ---------- find a building by address / name --------------------------
create or replace function public.vc_find(p_token text, p_query text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.team_members := public.vc_member(p_token); w text[]; r jsonb;
begin
  w := array(select x from unnest(regexp_split_to_array(
         ' ' || upper(regexp_replace(coalesce(p_query,''), '[^A-Za-z0-9 ]', ' ', 'g')) || ' ', '\s+')) x where x <> '');
  if coalesce(array_length(w,1),0) = 0 then return '[]'::jsonb; end if;
  w := array(select case x when 'STREET' then 'ST' when 'AVENUE' then 'AVE' when 'BOULEVARD' then 'BLVD' when 'DRIVE' then 'DR'
                          when 'ROAD' then 'RD' when 'LANE' then 'LN' when 'COURT' then 'CT' when 'PLACE' then 'PL' when 'PARKWAY' then 'PKWY'
                          when 'SUITE' then 'STE' else x end from unnest(w) x);
  select coalesce(jsonb_agg(j order by ord), '[]'::jsonb) into r from (
    select jsonb_build_object(
             'property_id', pr.id, 'building', pr.name, 'address', pr.address,
             'client_id', c.id, 'client', c.name,
             'building_contact', (select cc.name from public.client_contacts cc where cc.id = pr.contact_id),
             'past_proposals', (select count(*) from public.proposals p where p.property_id = pr.id and public.vc_can_see(m, p))) j,
           (case when pr.addr_key is not null and pr.addr_key like w[1] || ' %' then 0 else 1 end) ord
      from public.properties pr join public.clients c on c.id = pr.client_id
     where pr.active and c.active
       and (select bool_and(
              (' ' || upper(regexp_replace(concat_ws(' ', pr.address, pr.name, c.name, array_to_string(c.aliases,' ')), '[^A-Za-z0-9 ]', ' ', 'g')) || ' '
               || coalesce(pr.addr_key,'') || ' ') like '% ' || x || ' %') from unnest(w) x)
     limit 8) s;
  return r;
end $$;

-- ---------- one building: client, contact, past work (no prices) ------
create or replace function public.vc_property(p_token text, p_property uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.team_members := public.vc_member(p_token); pr public.properties; c public.clients; r jsonb;
begin
  select * into pr from public.properties where id = p_property and active;
  if pr.id is null then raise exception 'Building not found.'; end if;
  select * into c from public.clients where id = pr.client_id;
  select jsonb_build_object(
    'property_id', pr.id, 'building', pr.name, 'address', pr.address, 'building_notes', pr.notes,
    'client', jsonb_build_object('client_id', c.id, 'name', c.name, 'kind', c.kind, 'po_required', c.po_required,
               'managed_by', (select mc.name from public.clients mc where to_jsonb(c) ? 'managed_by' and mc.id::text = to_jsonb(c)->>'managed_by')),
    'building_contact', (select jsonb_build_object('name', cc.name, 'role', cc.role) from public.client_contacts cc
                          where cc.id = coalesce(pr.contact_id, (select x.id from public.client_contacts x where x.client_id = c.id and x.is_primary and x.active limit 1))),
    'past_proposals', coalesce((select jsonb_agg(jsonb_build_object(
          'num', p.num, 'date', coalesce(p.date_sent, p.created_at::date), 'service', p.service, 'frequency', p.frequency, 'status', p.status,
          'scope', (select string_agg(coalesce(nullif(i->>'description',''), i->>'service'), E'\n---\n')
                      from jsonb_array_elements(case when jsonb_typeof(p.items) = 'array' then p.items else '[]'::jsonb end) i
                     where coalesce(i->>'description', i->>'service', '') <> ''),
          'clarifications', p.clarifications) order by p.created_at desc)
        from (select * from public.proposals p where p.property_id = pr.id and public.vc_can_see(m, p) order by p.created_at desc limit 8) p), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- ---------- save a draft proposal (no prices) --------------------------
-- d = {property_id?, client_name?, site_address?, contact_name?, service, frequency?,
--      lines:[{title, tasks:[..], addon:bool, frequency?}], walk_notes?, measurements?}
create or replace function public.vc_draft(p_token text, d jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.team_members := public.vc_member(p_token); pr public.properties; c public.clients;
        items jsonb := '[]'::jsonb; l jsonb; txt text; n text; freq text := nullif(trim(d->>'frequency'),''); note text;
begin
  if jsonb_typeof(d->'lines') is distinct from 'array' or jsonb_array_length(d->'lines') = 0 then raise exception 'Give at least one service line.'; end if;
  if nullif(d->>'property_id','') is not null then
    select * into pr from public.properties where id = (d->>'property_id')::uuid and active;
    if pr.id is null then raise exception 'Building not found.'; end if;
    select * into c from public.clients where id = pr.client_id;
  elsif coalesce(nullif(trim(d->>'client_name'),''), nullif(trim(d->>'site_address'),'')) is null then
    raise exception 'Give the building (property_id) or a client name and site address.';
  end if;

  for l in select * from jsonb_array_elements(d->'lines') loop
    txt := coalesce(nullif(trim(l->>'title'),''), nullif(trim(d->>'service'),''), 'Service');
    if jsonb_typeof(l->'tasks') = 'array' then
      txt := txt || coalesce((select string_agg(E'\n• ' || trim(t #>> '{}'), '') from jsonb_array_elements(l->'tasks') t where trim(t #>> '{}') <> ''), '');
    end if;
    items := items || jsonb_build_array(jsonb_build_object(
      'type', case when (l->>'addon')::boolean then 'Add-on' else 'Service' end,
      'service', case when (l->>'addon')::boolean then '' else coalesce(nullif(trim(l->>'service'),''), d->>'service', '') end,
      'qty', 1, 'frequency', coalesce(nullif(trim(l->>'frequency'),''), freq, ''), 'amount', '', 'description', txt,
      'accepted', case when (l->>'addon')::boolean then false else null end));
  end loop;
  items := (select jsonb_agg(jsonb_strip_nulls(i)) from jsonb_array_elements(items) i);

  note := concat_ws(E'\n',
    '🎙 Drafted by voice (Claude) for ' || m.name || ' on ' || to_char(now() at time zone 'America/Los_Angeles', 'MM/DD/YYYY') || '. Not priced: price it in Pricing.',
    case when nullif(trim(d->>'measurements'),'') is not null then 'Site walk measurements: ' || trim(d->>'measurements') end,
    case when nullif(trim(d->>'walk_notes'),'') is not null then 'Site walk notes: ' || trim(d->>'walk_notes') end);

  -- stamp the triggers with this person (the key already proved who they are)
  perform set_config('request.jwt.claims', jsonb_build_object('email', m.email, 'aal', 'aal2')::text, true);
  insert into public.proposals(client, property, service, frequency, status, items, notes, client_id, property_id, site_address,
                               contact_name, sent_by, bd_rep, created_by)
  values (coalesce(c.name, nullif(trim(d->>'client_name'),''), 'New client (voice draft)'),
          coalesce(pr.name, pr.address, nullif(trim(d->>'site_address'),'')),
          nullif(trim(d->>'service'),''), freq, 'Estimating', items, note, c.id, pr.id,
          coalesce(pr.address, nullif(trim(d->>'site_address'),'')),
          coalesce((select cc.name from public.client_contacts cc where cc.id = pr.contact_id), nullif(trim(d->>'contact_name'),'')),
          case when m.role = 'BD Rep' then null else m.name end,
          case when m.role = 'BD Rep' then m.name else null end,
          m.name)
  returning num into n;
  insert into public.proposal_activity(num, by_name, kind, note) values (n, m.name, 'note', 'Draft made by voice after the site walk (Claude). Not priced yet.');
  perform set_config('request.jwt.claims', '{}', true);
  return jsonb_build_object('num', n, 'status', 'Estimating', 'lines', jsonb_array_length(items),
                            'next', 'Open ' || n || ' in the CRM, check the scope and price it. A senior estimator reviews it before it is sent.');
end $$;

grant execute on function public.vc_find(text, text), public.vc_property(text, uuid), public.vc_draft(text, jsonb) to anon, authenticated;
grant execute on function public.connector_key_new(text, text), public.connector_keys_list(), public.connector_key_revoke(bigint) to authenticated;
revoke execute on function public.connector_key_new(text, text), public.connector_keys_list(), public.connector_key_revoke(bigint) from anon;
notify pgrst, 'reload schema';
