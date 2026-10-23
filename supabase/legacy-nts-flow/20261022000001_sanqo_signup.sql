-- Sanqo Expense public onboarding: authenticated, verified owners only.
-- A single transaction creates a tenant, settings, and the first company administrator.
create table if not exists public.organisation_preferences (
  organisation_id uuid primary key references public.organisations(id) on delete cascade,
  industry text not null check (industry in ('construction','hospitality','consulting','other')),
  created_at timestamptz not null default now()
);
alter table public.organisation_preferences enable row level security;
create policy organisation_preferences_read on public.organisation_preferences
  for select to authenticated using (organisation_id = app.current_org());

create or replace function public.register_sanqo_organisation(p_name text, p_industry text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_email text; v_full_name text; v_org uuid; v_slug text;
begin
  if v_user is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select email, nullif(trim(raw_user_meta_data ->> 'full_name'), '')
    into v_email, v_full_name from auth.users
    where id = v_user and email_confirmed_at is not null;
  if v_email is null then raise exception 'Verified email required' using errcode='42501'; end if;
  if exists (select 1 from public.user_profiles where id = v_user) then
    raise exception 'Account already belongs to an organisation';
  end if;
  if length(trim(p_name)) not between 2 and 200 then raise exception 'Invalid company name'; end if;
  if p_industry not in ('construction','hospitality','consulting','other') then raise exception 'Invalid industry'; end if;
  -- Random suffix prevents collisions without exposing tenant enumeration.
  v_slug := left(coalesce(nullif(regexp_replace(lower(trim(p_name)), '[^a-z0-9]+', '-', 'g'), ''), 'company'), 48)
            || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
  v_org := app.provision_organisation(trim(p_name), v_slug);
  insert into public.organisation_preferences(organisation_id, industry) values(v_org, p_industry);
  insert into public.user_profiles(id, organisation_id, full_name, email, status)
    values(v_user, v_org, coalesce(v_full_name, 'Company owner'), lower(v_email), 'active');
  insert into public.user_roles(user_id, organisation_id, role_id)
    select v_user, v_org, id from public.roles where organisation_id is null and code='super_admin';
  return v_org;
end $$;
revoke all on function public.register_sanqo_organisation(text,text) from public, anon;
grant execute on function public.register_sanqo_organisation(text,text) to authenticated;
