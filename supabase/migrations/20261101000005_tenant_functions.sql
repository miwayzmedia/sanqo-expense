-- =============================================================================
-- Sanqo Expense — 0005 Tenant functions: provisioning, sign-up, switching,
-- invitations, members, roles, settings, feature preferences, structure, delegations.
-- Language: PostgreSQL (plpgsql)
--
-- Every public function is SECURITY DEFINER with an empty search_path, authorises
-- the caller itself and runs atomically. SQLSTATE P0001 = business rule,
-- 42501 = permission denied, P0002 = not found.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Internal helpers
-- -----------------------------------------------------------------------------
create or replace function app.role_id(p_org uuid, p_code text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.roles where code = p_code and (organisation_id is null or organisation_id = p_org)
  order by organisation_id nulls last limit 1
$$;

create or replace function app.max_rank(p_org uuid, p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(max(r.rank), 0) from public.member_roles mr join public.roles r on r.id = mr.role_id
   where mr.organisation_id = p_org and mr.user_id = p_user
$$;

create or replace function app.plan_limit(p_org uuid, p_key text) returns bigint
language sql stable security definer set search_path = '' as $$
  select nullif(p.limits ->> p_key, '')::bigint
    from public.subscriptions s join public.plans p on p.code = s.plan_code
   where s.organisation_id = p_org
$$;

create or replace function app.notify(p_org uuid, p_user uuid, p_type text, p_title text, p_body text,
  p_link text default null, p_expense uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_email text; v_pref public.notification_preferences;
begin
  insert into public.notifications (organisation_id, user_id, type, title, body, link, expense_id)
  values (p_org, p_user, p_type, left(p_title, 200), left(p_body, 1000), p_link, p_expense)
  returning id into v_id;
  -- Queue an email when the company has email notifications and the person has not opted out.
  if p_org is not null and app.feature_enabled(p_org, 'email_notifications') then
    select * into v_pref from public.notification_preferences where organisation_id = p_org and user_id = p_user;
    if coalesce(v_pref.email_enabled, true) and not (p_type = any (coalesce(v_pref.muted_types, '{}'))) then
      select email into v_email from public.profiles where id = p_user;
      if v_email is not null and v_email <> '' then
        insert into public.notification_deliveries (organisation_id, notification_id, user_id, template, to_email,
                                                    subject, body_text)
        values (p_org, v_id, p_user, p_type, v_email, left(p_title, 200),
                coalesce(p_body, '') || case when p_link is not null then E'\n\nOpen in Sanqo Expense: {{site_url}}' || p_link else '' end);
      end if;
    end if;
  end if;
  return v_id;
end $$;

-- Notify every active holder of a permission in an organisation (optionally excluding someone).
create or replace function app.notify_permission_holders(p_org uuid, p_permission text, p_type text, p_title text,
  p_body text, p_link text, p_expense uuid, p_exclude uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  for v_user in
    select distinct m.user_id from public.memberships m
      join public.member_roles mr on mr.user_id = m.user_id and mr.organisation_id = m.organisation_id
      join public.role_permissions rp on rp.role_id = mr.role_id and rp.permission_code = p_permission
     where m.organisation_id = p_org and m.status = 'active' and m.user_id is distinct from p_exclude
  loop
    perform app.notify(p_org, v_user, p_type, p_title, p_body, p_link, p_expense);
  end loop;
end $$;

-- Only the holder of members.manage_privileged can grant privileged roles, and nobody can grant
-- a role ranked at or above their own without it.
create or replace function app.assert_can_grant(p_org uuid, p_role_codes text[]) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_code text; v_role public.roles; v_my_rank integer := app.max_rank(p_org, auth.uid());
        v_priv boolean := app.has_permission('members.manage_privileged');
begin
  foreach v_code in array p_role_codes loop
    select * into v_role from public.roles where id = app.role_id(p_org, v_code);
    if v_role.id is null then
      raise exception 'Unknown role %', v_code using errcode = 'P0001';
    end if;
    if (v_role.is_privileged or v_role.rank >= v_my_rank) and not v_priv then
      raise exception 'You cannot grant the % role', v_role.name using errcode = '42501';
    end if;
  end loop;
end $$;

create or replace function app.assert_admin_remains(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.member_roles mr
                   join public.roles r on r.id = mr.role_id and r.code = 'company_admin' and r.organisation_id is null
                   join public.memberships m on m.user_id = mr.user_id and m.organisation_id = mr.organisation_id
                  where mr.organisation_id = p_org and m.status = 'active') then
    raise exception 'The company must keep at least one active Company Admin' using errcode = 'P0001';
  end if;
end $$;

create or replace function app.assert_seat_available(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_limit bigint := app.plan_limit(p_org, 'max_members'); v_used bigint;
begin
  if v_limit is null then return; end if;
  select (select count(*) from public.memberships where organisation_id = p_org and status in ('active', 'invited'))
       + (select count(*) from public.invitations where organisation_id = p_org and accepted_at is null
            and revoked_at is null and expires_at > now())
    into v_used;
  if v_used >= v_limit then
    raise exception 'Your plan allows % people. Upgrade under Billing to invite more.', v_limit using errcode = 'P0001';
  end if;
end $$;

-- Provision a new organisation with industry-neutral defaults.
create or replace function app.provision_organisation(p_name text, p_industry text, p_country char(2),
  p_base_currency char(3), p_timezone text, p_creator uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_slug text; v_wf uuid; v_ps public.platform_settings;
begin
  select * into v_ps from public.platform_settings;
  v_slug := left(coalesce(nullif(trim(both '-' from regexp_replace(lower(trim(p_name)), '[^a-z0-9]+', '-', 'g')), ''),
                          'company'), 60) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  insert into public.organisations (name, slug, industry, country_code, created_by)
  values (trim(p_name), v_slug, nullif(trim(p_industry), ''), p_country, p_creator) returning id into v_org;
  insert into public.organisation_settings (organisation_id, base_currency, timezone, mileage_unit)
  values (v_org, p_base_currency, p_timezone, case when p_country in ('GB', 'US') then 'mile' else 'km' end);
  insert into app.org_counters (organisation_id) values (v_org);
  insert into public.subscriptions (organisation_id, plan_code, status, trial_ends_at)
  values (v_org, v_ps.trial_plan_code, 'trialing', now() + make_interval(days => v_ps.trial_days));

  insert into public.expense_categories (organisation_id, name, sort_order, is_other) values
    (v_org, 'Travel', 10, false), (v_org, 'Accommodation', 20, false), (v_org, 'Meals & subsistence', 30, false),
    (v_org, 'Vehicle & fuel', 40, false), (v_org, 'Mileage', 45, false), (v_org, 'Office supplies', 50, false),
    (v_org, 'Software & subscriptions', 60, false), (v_org, 'Equipment', 70, false),
    (v_org, 'Training & development', 80, false), (v_org, 'Client entertainment', 90, false),
    (v_org, 'Phone & internet', 100, false), (v_org, 'Postage & courier', 110, false), (v_org, 'Other', 1000, true);

  insert into public.approval_workflows (organisation_id, name, description, priority, is_default)
  values (v_org, 'Standard approval', 'Line manager approves. If someone has no manager, Company and Finance Admins approve.',
          1000, true) returning id into v_wf;
  insert into public.approval_workflow_steps (organisation_id, workflow_id, step_order, name, approver_type)
  values (v_org, v_wf, 1, 'Line manager', 'manager');

  insert into public.retention_policies (organisation_id, record_type, retain_years, notes) values
    (v_org, 'expenses_and_documents', 6, 'Default. Confirm the period your jurisdiction requires.'),
    (v_org, 'audit_logs', 7, 'Default. Confirm the period your jurisdiction requires.'),
    (v_org, 'notifications', 2, 'Operational data only.');

  -- UK HMRC approved mileage allowance payments (AMAP) as an editable starting point for GBP companies.
  if p_base_currency = 'GBP' then
    insert into public.mileage_rates (organisation_id, name, vehicle_type, unit, currency, rate_minor,
                                      threshold_units, rate_after_threshold_minor, valid_from, notes) values
      (v_org, 'Car or van', 'car', 'mile', 'GBP', 45, 10000, 25, '2011-04-06', 'HMRC AMAP default. Please verify current rates.'),
      (v_org, 'Motorcycle', 'motorcycle', 'mile', 'GBP', 24, null, null, '2011-04-06', 'HMRC AMAP default. Please verify current rates.'),
      (v_org, 'Bicycle', 'bicycle', 'mile', 'GBP', 20, null, null, '2011-04-06', 'HMRC AMAP default. Please verify current rates.');
  end if;
  return v_org;
end $$;

create or replace function app.add_member(p_org uuid, p_user uuid, p_role_codes text[], p_actor uuid,
  p_department uuid default null, p_manager uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  insert into public.memberships (organisation_id, user_id, status, invited_by, joined_at, department_id, manager_user_id,
                                  status_changed_at)
  values (p_org, p_user, 'active', p_actor, now(), p_department,
          case when p_manager is not null and exists (select 1 from public.memberships where organisation_id = p_org
                 and user_id = p_manager and status = 'active') then p_manager end, now())
  on conflict (user_id, organisation_id) do update
     set status = 'active', joined_at = coalesce(public.memberships.joined_at, now()), status_changed_at = now();
  delete from public.member_roles where organisation_id = p_org and user_id = p_user;
  foreach v_code in array p_role_codes loop
    insert into public.member_roles (organisation_id, user_id, role_id, granted_by)
    values (p_org, p_user, app.role_id(p_org, v_code), p_actor) on conflict do nothing;
  end loop;
  insert into public.notification_preferences (organisation_id, user_id) values (p_org, p_user)
  on conflict do nothing;
end $$;

-- -----------------------------------------------------------------------------
-- Session context (one round trip for the application shell)
-- -----------------------------------------------------------------------------
create or replace function public.my_context() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_org uuid := app.current_org();
  v_profile public.profiles;
  v_result jsonb;
begin
  if v_uid is null then return null; end if;
  select * into v_profile from public.profiles where id = v_uid;
  v_result := jsonb_build_object(
    'user_id', v_uid,
    'email', v_profile.email,
    'full_name', v_profile.full_name,
    'aal', app.jwt_aal(),
    'is_platform_admin_member', exists (select 1 from public.platform_admins where user_id = v_uid and is_active),
    'is_platform_admin', app.is_platform_admin(),
    'organisations', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'status', o.status,
                                          'membership_status', m.status) order by o.name)
        from public.memberships m join public.organisations o on o.id = m.organisation_id
       where m.user_id = v_uid and m.status in ('active', 'suspended')), '[]'::jsonb),
    'current_org_id', v_org);
  if v_org is null then return v_result; end if;

  return v_result || jsonb_build_object('current', (
    select jsonb_build_object(
      'organisation', jsonb_build_object('id', o.id, 'name', o.name, 'industry', o.industry, 'country_code', o.country_code),
      'settings', to_jsonb(s),
      'membership', jsonb_build_object('job_title', m.job_title, 'department_id', m.department_id,
                                       'manager_user_id', m.manager_user_id, 'cost_centre_id', m.cost_centre_id),
      'roles', coalesce((select jsonb_agg(jsonb_build_object('code', r.code, 'name', r.name, 'is_privileged', r.is_privileged))
                           from public.member_roles mr join public.roles r on r.id = mr.role_id
                          where mr.organisation_id = v_org and mr.user_id = v_uid), '[]'::jsonb),
      'permissions', coalesce((select jsonb_agg(distinct p.code) from public.permissions p where app.has_permission(p.code)), '[]'::jsonb),
      'has_privileged_role', exists (select 1 from public.member_roles mr join public.roles r on r.id = mr.role_id
                                     where mr.organisation_id = v_org and mr.user_id = v_uid and r.is_privileged),
      'features', (select jsonb_object_agg(f.code, app.feature_enabled(v_org, f.code)) from public.features f),
      'access_state', app.org_access_state(v_org),
      'subscription', (select jsonb_build_object('plan_code', sub.plan_code, 'plan_name', pl.name, 'status', sub.status,
                                                 'trial_ends_at', sub.trial_ends_at, 'current_period_end', sub.current_period_end,
                                                 'cancel_at_period_end', sub.cancel_at_period_end)
                         from public.subscriptions sub join public.plans pl on pl.code = sub.plan_code
                        where sub.organisation_id = v_org),
      'unread_notifications', (select count(*) from public.notifications n where n.user_id = v_uid
                                and n.read_at is null and (n.organisation_id is null or n.organisation_id = v_org)))
      from public.organisations o
      join public.organisation_settings s on s.organisation_id = o.id
      join public.memberships m on m.organisation_id = o.id and m.user_id = v_uid
     where o.id = v_org));
end $$;

create or replace function public.touch_last_login() returns void
language sql security definer set search_path = '' as $$
  update public.profiles set last_login_at = now() where id = auth.uid();
$$;

create or replace function public.update_own_profile(p_full_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if length(trim(coalesce(p_full_name, ''))) not between 1 and 160 then
    raise exception 'Please enter your name (up to 160 characters)' using errcode = 'P0001';
  end if;
  update public.profiles set full_name = trim(p_full_name) where id = auth.uid();
end $$;

-- -----------------------------------------------------------------------------
-- Public sign-up: a verified user creates a new company workspace.
-- -----------------------------------------------------------------------------
create or replace function public.register_organisation(p_name text, p_industry text, p_country text,
  p_base_currency text, p_timezone text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_email text; v_org uuid; v_owned integer;
begin
  if v_uid is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if not (select signups_enabled from public.platform_settings) then
    raise exception 'New company sign-ups are temporarily closed' using errcode = 'P0001';
  end if;
  select email into v_email from auth.users where id = v_uid and email_confirmed_at is not null;
  if v_email is null then
    raise exception 'Please confirm your email address first' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_name, ''))) not between 2 and 200 then
    raise exception 'Please enter your company name' using errcode = 'P0001';
  end if;
  if p_industry is not null and length(p_industry) > 60 then
    raise exception 'Industry is too long' using errcode = 'P0001';
  end if;
  if p_country is null or p_country !~ '^[A-Z]{2}$' then
    raise exception 'Please choose a country' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.currencies where code = p_base_currency and is_active) then
    raise exception 'Please choose a supported currency' using errcode = 'P0001';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'Please choose a valid time zone' using errcode = 'P0001';
  end if;
  -- Abuse guard: one person can create a limited number of workspaces.
  select count(*) into v_owned from public.organisations where created_by = v_uid;
  if v_owned >= 5 then
    raise exception 'You have reached the maximum number of companies you can create. Contact Sanqo support.'
      using errcode = 'P0001';
  end if;

  perform set_config('sanqo.actor', v_uid::text, true);
  perform app.audit_context('organisation.registered');
  v_org := app.provision_organisation(p_name, p_industry, p_country::char(2), p_base_currency::char(3), p_timezone, v_uid);
  perform app.add_member(v_org, v_uid, array['company_admin'], v_uid);
  update public.profiles set active_organisation_id = v_org where id = v_uid;
  return v_org;
end $$;

create or replace function public.switch_organisation(p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Please sign in' using errcode = '42501'; end if;
  if not exists (select 1 from public.memberships m join public.organisations o on o.id = m.organisation_id
                  where m.user_id = auth.uid() and m.organisation_id = p_org and m.status = 'active'
                    and o.status = 'active') then
    raise exception 'You are not an active member of that organisation' using errcode = '42501';
  end if;
  update public.profiles set active_organisation_id = p_org where id = auth.uid();
end $$;

-- -----------------------------------------------------------------------------
-- Invitations
-- -----------------------------------------------------------------------------
create or replace function public.create_invitation(p_email text, p_full_name text, p_role_codes text[],
  p_department_id uuid default null, p_manager_user_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.memberships;
  v_email text := lower(trim(coalesce(p_email, '')));
  v_token text := encode(extensions.gen_random_bytes(32), 'hex');
  v_id uuid;
  v_codes text[] := coalesce(nullif(p_role_codes, '{}'), array['employee']);
begin
  v_me := app.require_permission('members.invite');
  perform app.require_writable(v_me.organisation_id);
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    raise exception 'Please enter a valid email address' using errcode = 'P0001';
  end if;
  perform app.assert_can_grant(v_me.organisation_id, v_codes);
  if exists (select 1 from public.memberships m join public.profiles p on p.id = m.user_id
              where m.organisation_id = v_me.organisation_id and lower(p.email) = v_email and m.status = 'active') then
    raise exception 'This person is already a member' using errcode = 'P0001';
  end if;
  if p_department_id is not null and not exists (select 1 from public.departments
      where id = p_department_id and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown department' using errcode = 'P0001';
  end if;
  if p_manager_user_id is not null and not exists (select 1 from public.memberships
      where user_id = p_manager_user_id and organisation_id = v_me.organisation_id and status = 'active') then
    raise exception 'Unknown manager' using errcode = 'P0001';
  end if;
  -- Replace any previous open invitation for the same address.
  perform app.audit_context('invitation.created');
  update public.invitations set revoked_at = now()
   where organisation_id = v_me.organisation_id and lower(email) = v_email and accepted_at is null and revoked_at is null;
  perform app.assert_seat_available(v_me.organisation_id);
  insert into public.invitations (organisation_id, email, full_name, role_codes, department_id, manager_user_id,
                                  token_hash, invited_by, expires_at)
  values (v_me.organisation_id, v_email, nullif(trim(p_full_name), ''), v_codes, p_department_id, p_manager_user_id,
          encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid(), now() + interval '7 days')
  returning id into v_id;
  -- The plain token is returned once so the server can email the link; it is never stored.
  return jsonb_build_object('invitation_id', v_id, 'token', v_token, 'email', v_email,
    'organisation_name', (select name from public.organisations where id = v_me.organisation_id),
    'inviter_name', (select full_name from public.profiles where id = auth.uid()));
end $$;

create or replace function public.revoke_invitation(p_invitation_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('members.invite');
  perform app.audit_context('invitation.revoked');
  update public.invitations set revoked_at = now()
   where id = p_invitation_id and organisation_id = v_me.organisation_id and accepted_at is null and revoked_at is null;
  if not found then raise exception 'Invitation not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.resend_invitation(p_invitation_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_inv public.invitations; v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  v_me := app.require_permission('members.invite');
  perform app.require_writable(v_me.organisation_id);
  select * into v_inv from public.invitations
   where id = p_invitation_id and organisation_id = v_me.organisation_id and accepted_at is null and revoked_at is null
   for update;
  if v_inv.id is null then raise exception 'Invitation not found' using errcode = 'P0002'; end if;
  perform app.audit_context('invitation.resent');
  update public.invitations set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
         expires_at = now() + interval '7 days' where id = v_inv.id;
  return jsonb_build_object('invitation_id', v_inv.id, 'token', v_token, 'email', v_inv.email,
    'organisation_name', (select name from public.organisations where id = v_me.organisation_id),
    'inviter_name', (select full_name from public.profiles where id = auth.uid()));
end $$;

-- Minimal, non-sensitive details for the invitation landing page (callable before sign-in).
create or replace function public.get_invitation(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'organisation_name', o.name,
    'email', i.email,
    'inviter_name', p.full_name,
    'expired', i.expires_at <= now(),
    'usable', i.accepted_at is null and i.revoked_at is null and i.expires_at > now() and o.status = 'active')
  from public.invitations i
  join public.organisations o on o.id = i.organisation_id
  left join public.profiles p on p.id = i.invited_by
  where p_token ~ '^[a-f0-9]{64}$'
    and i.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
$$;

create or replace function public.accept_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_email text; v_inv public.invitations;
begin
  if v_uid is null then raise exception 'Please sign in to accept the invitation' using errcode = '42501'; end if;
  if p_token !~ '^[a-f0-9]{64}$' then raise exception 'This invitation link is not valid' using errcode = 'P0001'; end if;
  select * into v_inv from public.invitations
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') for update;
  if v_inv.id is null or v_inv.revoked_at is not null then
    raise exception 'This invitation link is not valid' using errcode = 'P0001';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'This invitation has already been used' using errcode = 'P0001';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'This invitation has expired. Ask your administrator to send a new one.' using errcode = 'P0001';
  end if;
  select lower(email) into v_email from auth.users where id = v_uid and email_confirmed_at is not null;
  if v_email is null or v_email <> lower(v_inv.email) then
    raise exception 'This invitation was sent to a different email address' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organisations where id = v_inv.organisation_id and status = 'active') then
    raise exception 'This organisation is not available' using errcode = 'P0001';
  end if;
  perform set_config('sanqo.actor', v_uid::text, true);
  perform app.audit_context('invitation.accepted');
  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  perform app.add_member(v_inv.organisation_id, v_uid, v_inv.role_codes, v_inv.invited_by,
                         v_inv.department_id, v_inv.manager_user_id);
  update public.profiles set active_organisation_id = v_inv.organisation_id,
         full_name = case when full_name = '' then coalesce(v_inv.full_name, '') else full_name end
   where id = v_uid;
  perform app.notify(v_inv.organisation_id, v_inv.invited_by, 'member.joined',
    coalesce(nullif((select full_name from public.profiles where id = v_uid), ''), v_email) || ' joined',
    'Your invitation was accepted.', '/settings/members', null);
  return v_inv.organisation_id;
end $$;

-- -----------------------------------------------------------------------------
-- Members
-- -----------------------------------------------------------------------------
create or replace function app.target_member(p_org uuid, p_user uuid) returns public.memberships
language plpgsql stable security definer set search_path = '' as $$
declare v public.memberships;
begin
  select * into v from public.memberships where organisation_id = p_org and user_id = p_user;
  if v.id is null then raise exception 'Person not found' using errcode = 'P0002'; end if;
  -- Changing someone holding a privileged role requires members.manage_privileged.
  if exists (select 1 from public.member_roles mr join public.roles r on r.id = mr.role_id
              where mr.organisation_id = p_org and mr.user_id = p_user and r.is_privileged)
     and not app.has_permission('members.manage_privileged') then
    raise exception 'Only a Company Admin can change an administrator' using errcode = '42501';
  end if;
  return v;
end $$;

-- p_data keys: job_title, department_id, manager_user_id, cost_centre_id, employee_number
create or replace function public.update_member(p_user_id uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_t public.memberships; v_mgr uuid := nullif(p_data ->> 'manager_user_id', '')::uuid;
        v_dept uuid := nullif(p_data ->> 'department_id', '')::uuid; v_cc uuid := nullif(p_data ->> 'cost_centre_id', '')::uuid;
begin
  v_me := app.require_permission('members.manage');
  perform app.require_writable(v_me.organisation_id);
  v_t := app.target_member(v_me.organisation_id, p_user_id);
  if v_mgr is not null then
    if v_mgr = p_user_id then raise exception 'A person cannot be their own manager' using errcode = 'P0001'; end if;
    if not exists (select 1 from public.memberships where organisation_id = v_me.organisation_id and user_id = v_mgr
                    and status = 'active') then
      raise exception 'Unknown manager' using errcode = 'P0001';
    end if;
    -- Prevent management cycles.
    if exists (with recursive chain(uid, depth) as (
                 select v_mgr, 1
                 union all
                 select m.manager_user_id, c.depth + 1 from chain c
                   join public.memberships m on m.organisation_id = v_me.organisation_id and m.user_id = c.uid
                  where m.manager_user_id is not null and c.depth < 50)
               select 1 from chain where uid = p_user_id) then
      raise exception 'That would create a management loop' using errcode = 'P0001';
    end if;
  end if;
  if v_dept is not null and not exists (select 1 from public.departments where id = v_dept and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown department' using errcode = 'P0001';
  end if;
  if v_cc is not null and not exists (select 1 from public.cost_centres where id = v_cc and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown cost centre' using errcode = 'P0001';
  end if;
  perform app.audit_context('member.updated');
  -- Only the keys present in p_data are changed.
  update public.memberships set
    job_title = case when p_data ? 'job_title' then nullif(left(trim(coalesce(p_data ->> 'job_title', '')), 120), '') else job_title end,
    department_id = case when p_data ? 'department_id' then v_dept else department_id end,
    manager_user_id = case when p_data ? 'manager_user_id' then v_mgr else manager_user_id end,
    cost_centre_id = case when p_data ? 'cost_centre_id' then v_cc else cost_centre_id end,
    employee_number = case when p_data ? 'employee_number' then nullif(left(trim(coalesce(p_data ->> 'employee_number', '')), 40), '')
                           else employee_number end
   where id = v_t.id;
end $$;

create or replace function public.set_member_roles(p_user_id uuid, p_role_codes text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_t public.memberships; v_code text;
begin
  v_me := app.require_permission('members.manage');
  perform app.require_writable(v_me.organisation_id);
  v_t := app.target_member(v_me.organisation_id, p_user_id);
  if coalesce(cardinality(p_role_codes), 0) = 0 then
    raise exception 'Choose at least one role' using errcode = 'P0001';
  end if;
  perform app.assert_can_grant(v_me.organisation_id, p_role_codes);
  -- Removing roles is also a grant decision: you cannot remove a role you could not grant.
  perform app.assert_can_grant(v_me.organisation_id,
    array(select r.code from public.member_roles mr join public.roles r on r.id = mr.role_id
           where mr.organisation_id = v_me.organisation_id and mr.user_id = p_user_id
             and r.code <> all (p_role_codes)));
  perform app.audit_context('member.roles_changed');
  delete from public.member_roles where organisation_id = v_me.organisation_id and user_id = p_user_id;
  foreach v_code in array p_role_codes loop
    insert into public.member_roles (organisation_id, user_id, role_id, granted_by)
    values (v_me.organisation_id, p_user_id, app.role_id(v_me.organisation_id, v_code), auth.uid())
    on conflict do nothing;
  end loop;
  perform app.assert_admin_remains(v_me.organisation_id);
  perform app.notify(v_me.organisation_id, p_user_id, 'member.roles_changed', 'Your roles have changed',
    'An administrator updated your roles in ' || (select name from public.organisations where id = v_me.organisation_id) || '.',
    '/profile', null);
end $$;

create or replace function public.set_member_status(p_user_id uuid, p_status public.membership_status, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_t public.memberships;
begin
  v_me := app.require_permission('members.manage');
  v_t := app.target_member(v_me.organisation_id, p_user_id);
  if p_user_id = auth.uid() then
    raise exception 'You cannot change your own status' using errcode = 'P0001';
  end if;
  if p_status not in ('active', 'suspended', 'deactivated') then
    raise exception 'Invalid status' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Please give a reason' using errcode = 'P0001';
  end if;
  if p_status = 'active' then
    perform app.require_writable(v_me.organisation_id);
    if v_t.status <> 'active' then perform app.assert_seat_available(v_me.organisation_id); end if;
  end if;
  perform app.audit_context('member.status_' || p_status::text, p_reason);
  update public.memberships set status = p_status, status_changed_at = now(), status_changed_by = auth.uid()
   where id = v_t.id;
  -- Revoke delegations to or from someone who leaves.
  if p_status <> 'active' then
    update public.approval_delegations set revoked_at = now(), revoked_by = auth.uid()
     where organisation_id = v_me.organisation_id and revoked_at is null
       and (delegator_user_id = p_user_id or delegate_user_id = p_user_id);
  end if;
  perform app.assert_admin_remains(v_me.organisation_id);
end $$;

create or replace function public.leave_organisation() returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  perform app.audit_context('member.left');
  update public.memberships set status = 'deactivated', status_changed_at = now(), status_changed_by = auth.uid()
   where id = v_me.id;
  perform app.assert_admin_remains(v_me.organisation_id);
  update public.profiles set active_organisation_id = null where id = auth.uid();
end $$;

-- -----------------------------------------------------------------------------
-- Custom roles (optional module)
-- -----------------------------------------------------------------------------
create or replace function public.upsert_custom_role(p_id uuid, p_code text, p_name text, p_description text,
  p_permissions text[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid; v_p text; v_priv boolean;
begin
  v_me := app.require_permission('roles.manage');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'custom_roles');
  if p_code !~ '^[a-z_]{2,64}$' or p_code in (select code from public.roles where organisation_id is null) then
    raise exception 'Choose a different role code (lowercase letters and underscores)' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'Please enter a role name' using errcode = 'P0001';
  end if;
  -- You can only hand out permissions you hold yourself (prevents privilege escalation).
  foreach v_p in array coalesce(p_permissions, '{}') loop
    if not exists (select 1 from public.permissions where code = v_p) then
      raise exception 'Unknown permission %', v_p using errcode = 'P0001';
    end if;
    if not app.has_permission(v_p) then
      raise exception 'You cannot grant a permission you do not hold (%)', v_p using errcode = '42501';
    end if;
  end loop;
  v_priv := coalesce(p_permissions, '{}') && array['org.manage_settings', 'org.manage_features', 'org.manage_billing',
    'org.export_data', 'org.manage_retention', 'members.manage', 'members.manage_privileged', 'roles.manage',
    'expenses.view_all', 'reimbursements.manage', 'org.view_audit'];
  perform app.audit_context(case when p_id is null then 'role.created' else 'role.updated' end);
  if p_id is null then
    insert into public.roles (organisation_id, code, name, description, is_privileged, is_system, rank)
    values (v_me.organisation_id, p_code, trim(p_name), nullif(trim(p_description), ''), v_priv, false,
            least(app.max_rank(v_me.organisation_id, auth.uid()) - 1, 90))
    returning id into v_id;
  else
    update public.roles set name = trim(p_name), description = nullif(trim(p_description), ''), is_privileged = v_priv
     where id = p_id and organisation_id = v_me.organisation_id and not is_system returning id into v_id;
    if v_id is null then raise exception 'Role not found' using errcode = 'P0002'; end if;
    delete from public.role_permissions where role_id = v_id;
  end if;
  insert into public.role_permissions (role_id, permission_code)
  select v_id, unnest(coalesce(p_permissions, '{}')) on conflict do nothing;
  return v_id;
end $$;

create or replace function public.delete_custom_role(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('roles.manage');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'custom_roles');
  if exists (select 1 from public.member_roles where role_id = p_id) then
    raise exception 'Remove this role from everyone before deleting it' using errcode = 'P0001';
  end if;
  perform app.audit_context('role.deleted');
  delete from public.roles where id = p_id and organisation_id = v_me.organisation_id and not is_system;
  if not found then raise exception 'Role not found' using errcode = 'P0002'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Company settings and feature preferences
-- -----------------------------------------------------------------------------
create or replace function public.update_organisation_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_s public.organisation_settings; v_new_base text;
begin
  v_me := app.require_permission('org.manage_settings');
  perform app.require_writable(v_me.organisation_id);
  select * into v_s from public.organisation_settings where organisation_id = v_me.organisation_id for update;
  if p ? 'name' and length(trim(coalesce(p ->> 'name', ''))) not between 2 and 200 then
    raise exception 'Please enter the company name' using errcode = 'P0001';
  end if;
  if p ? 'timezone' and not exists (select 1 from pg_catalog.pg_timezone_names where name = p ->> 'timezone') then
    raise exception 'Please choose a valid time zone' using errcode = 'P0001';
  end if;
  v_new_base := upper(coalesce(p ->> 'base_currency', v_s.base_currency));
  if v_new_base <> v_s.base_currency then
    if exists (select 1 from public.expenses where organisation_id = v_me.organisation_id and status <> 'draft') then
      raise exception 'The base currency cannot change after expenses have been submitted' using errcode = 'P0001';
    end if;
    if not exists (select 1 from public.currencies where code = v_new_base and is_active) then
      raise exception 'Unsupported currency' using errcode = 'P0001';
    end if;
  end if;
  if p ? 'mfa_required_for_privileged' and not (p ->> 'mfa_required_for_privileged')::boolean
     and v_s.mfa_required_for_privileged and app.jwt_aal() <> 'aal2' then
    raise exception 'Turn on two-step verification for your own account before changing this setting' using errcode = '42501';
  end if;
  perform app.audit_context('organisation.settings_updated');
  update public.organisations set
    name = coalesce(nullif(trim(p ->> 'name'), ''), name),
    industry = case when p ? 'industry' then nullif(left(trim(p ->> 'industry'), 60), '') else industry end,
    country_code = case when p ? 'country_code' and (p ->> 'country_code') ~ '^[A-Z]{2}$' then (p ->> 'country_code')::char(2) else country_code end
   where id = v_me.organisation_id;
  update public.organisation_settings set
    base_currency = v_new_base::char(3),
    timezone = coalesce(p ->> 'timezone', timezone),
    locale = coalesce(p ->> 'locale', locale),
    financial_year_start_month = coalesce((p ->> 'financial_year_start_month')::smallint, financial_year_start_month),
    financial_year_start_day = coalesce((p ->> 'financial_year_start_day')::smallint, financial_year_start_day),
    expense_reference_prefix = coalesce(upper(p ->> 'expense_reference_prefix'), expense_reference_prefix),
    max_upload_mb = coalesce((p ->> 'max_upload_mb')::smallint, max_upload_mb),
    mfa_required_for_privileged = coalesce((p ->> 'mfa_required_for_privileged')::boolean, mfa_required_for_privileged),
    receipt_required_over_minor = coalesce((p ->> 'receipt_required_over_minor')::bigint, receipt_required_over_minor),
    duplicate_date_window_days = coalesce((p ->> 'duplicate_date_window_days')::smallint, duplicate_date_window_days),
    submission_window_days = case when p ? 'submission_window_days' then nullif(p ->> 'submission_window_days', '')::smallint
                                  else submission_window_days end,
    allow_employee_fx_rates = coalesce((p ->> 'allow_employee_fx_rates')::boolean, allow_employee_fx_rates),
    mileage_unit = coalesce(p ->> 'mileage_unit', mileage_unit),
    updated_by = auth.uid()
   where organisation_id = v_me.organisation_id;
end $$;

create or replace function public.set_feature_enabled(p_feature text, p_enabled boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_f public.features;
begin
  v_me := app.require_permission('org.manage_features');
  select * into v_f from public.features where code = p_feature;
  if v_f.code is null then raise exception 'Unknown feature' using errcode = 'P0002'; end if;
  if v_f.is_core then
    raise exception '% is a core feature and cannot be switched off', v_f.name using errcode = 'P0001';
  end if;
  if p_enabled then
    perform app.require_writable(v_me.organisation_id);
    if not v_f.platform_enabled then
      raise exception '% is temporarily unavailable' , v_f.name using errcode = 'P0001';
    end if;
    if not app.feature_entitled(v_me.organisation_id, p_feature) then
      raise exception '% is not included in your plan', v_f.name using errcode = 'P0001';
    end if;
  end if;
  perform app.audit_context(case when p_enabled then 'feature.enabled' else 'feature.disabled' end);
  insert into public.organisation_feature_settings (organisation_id, feature_code, enabled, updated_by)
  values (v_me.organisation_id, p_feature, p_enabled, auth.uid())
  on conflict (organisation_id, feature_code) do update set enabled = excluded.enabled, updated_by = excluded.updated_by,
    updated_at = now();
end $$;

-- -----------------------------------------------------------------------------
-- Company structure and catalogue
-- -----------------------------------------------------------------------------
create or replace function public.upsert_department(p_id uuid, p_name text, p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid;
begin
  v_me := app.require_permission('structure.manage');
  perform app.require_writable(v_me.organisation_id);
  if length(trim(coalesce(p_name, ''))) not between 1 and 120 then
    raise exception 'Please enter a name' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.departments (organisation_id, name, is_active) values (v_me.organisation_id, trim(p_name), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.departments set name = trim(p_name), is_active = coalesce(p_is_active, is_active)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Department not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'A department with that name already exists' using errcode = 'P0001';
end $$;

create or replace function public.upsert_cost_centre(p_id uuid, p_code text, p_name text, p_owner_user_id uuid,
  p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid;
begin
  v_me := app.require_permission('structure.manage');
  perform app.require_writable(v_me.organisation_id);
  if p_owner_user_id is not null and not exists (select 1 from public.memberships
      where organisation_id = v_me.organisation_id and user_id = p_owner_user_id) then
    raise exception 'Unknown owner' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.cost_centres (organisation_id, code, name, owner_user_id, is_active)
    values (v_me.organisation_id, trim(p_code), trim(p_name), p_owner_user_id, coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.cost_centres set code = trim(p_code), name = trim(p_name), owner_user_id = p_owner_user_id,
           is_active = coalesce(p_is_active, is_active)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Cost centre not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception
  when unique_violation then raise exception 'That cost centre code is already used' using errcode = 'P0001';
  when check_violation then raise exception 'Please check the code (letters, numbers, . _ -) and name' using errcode = 'P0001';
end $$;

create or replace function public.upsert_project(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid; v_cc uuid := nullif(p ->> 'cost_centre_id', '')::uuid;
begin
  v_me := app.require_permission('structure.manage');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'projects');
  if v_cc is not null and not exists (select 1 from public.cost_centres where id = v_cc and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown cost centre' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.projects (organisation_id, code, name, client_name, cost_centre_id, is_billable, is_active, starts_on, ends_on)
    values (v_me.organisation_id, trim(p ->> 'code'), trim(p ->> 'name'), nullif(trim(p ->> 'client_name'), ''), v_cc,
            coalesce((p ->> 'is_billable')::boolean, false), coalesce((p ->> 'is_active')::boolean, true),
            nullif(p ->> 'starts_on', '')::date, nullif(p ->> 'ends_on', '')::date)
    returning id into v_id;
  else
    update public.projects set code = trim(p ->> 'code'), name = trim(p ->> 'name'),
           client_name = nullif(trim(p ->> 'client_name'), ''), cost_centre_id = v_cc,
           is_billable = coalesce((p ->> 'is_billable')::boolean, is_billable),
           is_active = coalesce((p ->> 'is_active')::boolean, is_active),
           starts_on = nullif(p ->> 'starts_on', '')::date, ends_on = nullif(p ->> 'ends_on', '')::date
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Project not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception
  when unique_violation then raise exception 'That project code is already used' using errcode = 'P0001';
  when check_violation then raise exception 'Please check the project code, name and dates' using errcode = 'P0001';
end $$;

create or replace function public.upsert_category(p_id uuid, p_name text, p_description text, p_gl_code text,
  p_sort_order integer, p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid;
begin
  v_me := app.require_permission('catalog.manage');
  perform app.require_writable(v_me.organisation_id);
  if length(trim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'Please enter a category name' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.expense_categories (organisation_id, name, description, gl_code, sort_order, is_active)
    values (v_me.organisation_id, trim(p_name), nullif(trim(p_description), ''), nullif(trim(p_gl_code), ''),
            coalesce(p_sort_order, 100), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.expense_categories set name = trim(p_name), description = nullif(trim(p_description), ''),
           gl_code = nullif(trim(p_gl_code), ''), sort_order = coalesce(p_sort_order, sort_order),
           is_active = coalesce(p_is_active, is_active)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Category not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'A category with that name already exists' using errcode = 'P0001';
end $$;

-- -----------------------------------------------------------------------------
-- Approval delegation (optional module: advanced_approvals)
-- -----------------------------------------------------------------------------
create or replace function public.create_delegation(p_delegate_user_id uuid, p_starts_at timestamptz,
  p_ends_at timestamptz, p_reason text, p_delegator_user_id uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_delegator uuid := coalesce(p_delegator_user_id, auth.uid()); v_id uuid;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'advanced_approvals');
  if v_delegator = auth.uid() then
    if not app.has_permission('expenses.approve') then
      raise exception 'Only approvers can delegate approvals' using errcode = '42501';
    end if;
  elsif not app.has_permission('workflows.manage') then
    raise exception 'You can only delegate your own approvals' using errcode = '42501';
  end if;
  if not app.user_has_permission(p_delegate_user_id, v_me.organisation_id, 'expenses.approve', 'aal2') then
    raise exception 'The delegate must be an active approver' using errcode = 'P0001';
  end if;
  if p_ends_at <= greatest(p_starts_at, now()) then
    raise exception 'The delegation must end in the future and after it starts' using errcode = 'P0001';
  end if;
  perform app.audit_context('delegation.created', p_reason);
  insert into public.approval_delegations (organisation_id, delegator_user_id, delegate_user_id, starts_at, ends_at,
                                           reason, created_by)
  values (v_me.organisation_id, v_delegator, p_delegate_user_id, p_starts_at, p_ends_at, nullif(trim(p_reason), ''),
          auth.uid())
  returning id into v_id;
  perform app.notify(v_me.organisation_id, p_delegate_user_id, 'delegation.created', 'You can approve on someone''s behalf',
    coalesce((select full_name from public.profiles where id = v_delegator), 'A colleague') ||
    ' delegated their approvals to you until ' || to_char(p_ends_at, 'DD Mon YYYY') || '.', '/approvals', null);
  return v_id;
exception when check_violation then
  raise exception 'Please check the delegation dates (maximum one year) and delegate' using errcode = 'P0001';
end $$;

create or replace function public.revoke_delegation(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  perform app.audit_context('delegation.revoked');
  update public.approval_delegations set revoked_at = now(), revoked_by = auth.uid()
   where id = p_id and organisation_id = v_me.organisation_id and revoked_at is null
     and (delegator_user_id = auth.uid() or app.has_permission('workflows.manage'));
  if not found then raise exception 'Delegation not found' using errcode = 'P0002'; end if;
end $$;

-- -----------------------------------------------------------------------------
-- Notifications
-- -----------------------------------------------------------------------------
create or replace function public.mark_notifications_read(p_notification_id uuid default null) returns void
language sql security definer set search_path = '' as $$
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null
     and (p_notification_id is null or id = p_notification_id);
$$;

create or replace function public.update_notification_preferences(p_email_enabled boolean, p_muted_types text[])
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  insert into public.notification_preferences (organisation_id, user_id, email_enabled, muted_types)
  values (v_me.organisation_id, auth.uid(), coalesce(p_email_enabled, true), coalesce(p_muted_types, '{}'))
  on conflict (organisation_id, user_id) do update set email_enabled = excluded.email_enabled,
    muted_types = excluded.muted_types, updated_at = now();
end $$;
