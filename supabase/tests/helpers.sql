-- =============================================================================
-- Sanqo Expense — shared database test helpers (loaded before every *.test.sql).
-- Language: PostgreSQL
-- tests.login() sets JWT claims exactly as PostgREST would and switches to the
-- `authenticated` role, so Row Level Security and grants apply as in production.
-- =============================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create schema tests;
grant usage on schema tests to authenticated, anon, service_role;

create table tests.ids (k text primary key, v uuid);
grant select, insert, update on tests.ids to authenticated, service_role;

create or replace function tests.id(p_k text) returns uuid language sql stable as $$
  select v from tests.ids where k = p_k
$$;
create or replace function tests.put(p_k text, p_v uuid) returns uuid language sql as $$
  insert into tests.ids values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v
$$;

-- Create a confirmed auth user (the profile is created by the auth trigger).
create or replace function tests.user(p_key text, p_name text, p_confirmed boolean default true) returns uuid
language plpgsql security definer as $$
declare v uuid;
begin
  insert into auth.users (email, email_confirmed_at, raw_user_meta_data)
  values (p_key || '@example.test', case when p_confirmed then now() end, jsonb_build_object('full_name', p_name))
  returning id into v;
  perform tests.put(p_key, v);
  return v;
end $$;

create or replace function tests.login(p_key text, p_aal text default 'aal2') returns void
language plpgsql as $$
begin
  perform set_config('role', 'none', false);
  perform set_config('request.jwt.claims',
    json_build_object('sub', tests.id(p_key), 'role', 'authenticated', 'aal', p_aal)::text, false);
  perform set_config('role', 'authenticated', false);
end $$;

create or replace function tests.anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', false);
  perform set_config('request.jwt.claims', '{"role":"anon"}', false);
  perform set_config('role', 'anon', false);
end $$;

create or replace function tests.service() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', false);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  perform set_config('role', 'service_role', false);
end $$;

create or replace function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', false);
  perform set_config('request.jwt.claims', '', false);
end $$;

-- Assert that a statement fails with an error message matching a pattern.
create or replace function tests.throws(p_sql text, p_pattern text, p_label text default null) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm !~* p_pattern then
      raise exception 'ASSERTION FAILED [%]: expected error matching "%", got "%" for: %',
        coalesce(p_label, p_sql), p_pattern, sqlerrm, p_sql;
    end if;
    raise notice 'ok - %', coalesce(p_label, 'throws: ' || p_pattern);
    return;
  end;
  raise exception 'ASSERTION FAILED [%]: expected an error matching "%" but it succeeded: %',
    coalesce(p_label, p_sql), p_pattern, p_sql;
end $$;

create or replace function tests.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'ASSERTION FAILED [%]: expected %, got %', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok - %', p_label;
end $$;

create or replace function tests.ok(p_cond boolean, p_label text) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'ASSERTION FAILED [%]', p_label; end if;
  raise notice 'ok - %', p_label;
end $$;

-- Register a document the way the server does (service role, on behalf of the actor).
create or replace function tests.attach(p_actor_key text, p_expense uuid, p_sha text default null) returns uuid
language plpgsql security definer as $$
declare v_claims text := current_setting('request.jwt.claims', true); v_org uuid; v uuid;
begin
  select organisation_id into v_org from public.expenses where id = p_expense;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  v := public.register_document(tests.id(p_actor_key), v_org, p_expense,
         v_org || '/' || p_expense || '/' || gen_random_uuid() || '.pdf', 'receipt.pdf', 'application/pdf', 1024,
         coalesce(p_sha, encode(extensions.digest(gen_random_uuid()::text, 'sha256'), 'hex')), 1, 'receipt');
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), false);
  return v;
end $$;

grant execute on all functions in schema tests to authenticated, anon, service_role;

-- Build a company: owner registers it; others are invited and accept.
-- p_people: [{"key":"bob","name":"Bob","roles":["employee"],"manager":"alice"}]
create or replace function tests.company(p_owner text, p_name text, p_currency text default 'GBP',
  p_people jsonb default '[]') returns uuid
language plpgsql as $$
declare v_org uuid; p jsonb; v_inv jsonb;
begin
  perform tests.login(p_owner);
  v_org := public.register_organisation(p_name, 'Professional services', 'GB', p_currency, 'Europe/London');
  perform tests.logout();
  perform tests.put('org_' || p_owner, v_org);
  for p in select * from jsonb_array_elements(p_people) loop
    if tests.id(p ->> 'key') is null then perform tests.user(p ->> 'key', p ->> 'name'); end if;
    perform tests.login(p_owner);
    v_inv := public.create_invitation(p ->> 'key' || '@example.test', p ->> 'name',
              array(select jsonb_array_elements_text(coalesce(p -> 'roles', '["employee"]'))), null,
              tests.id(p ->> 'manager'));
    perform tests.login(p ->> 'key');
    perform public.accept_invitation(v_inv ->> 'token');
    perform tests.logout();
  end loop;
  return v_org;
end $$;
