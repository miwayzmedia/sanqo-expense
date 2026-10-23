-- =============================================================================
-- Sanqo Expense — 0003 Access helpers, integrity triggers, audit chain, RLS
-- Language: PostgreSQL (plpgsql/sql)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Generic helpers
-- -----------------------------------------------------------------------------
create or replace function app.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['profiles', 'organisations', 'organisation_settings', 'memberships', 'expense_categories',
    'expense_policies', 'approval_workflows', 'expenses', 'budgets', 'plans', 'features', 'subscriptions',
    'notification_preferences', 'retention_policies'] loop
    execute format('create trigger trg_%1$s_updated before update on public.%1$I for each row execute function app.set_updated_at()', t);
  end loop;
end $$;

-- Append-only tables. A narrowly scoped session flag set only inside the retention
-- purge function allows lawful destruction after the retention period.
create or replace function app.block_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception '% on % is not permitted: records are append-only', tg_op, tg_table_name
    using errcode = 'P0001';
end $$;

do $$
declare t text;
begin
  foreach t in array array['audit_logs', 'platform_audit_events', 'approval_decisions', 'documents', 'expense_comments'] loop
    execute format('create trigger trg_%1$s_immutable before update or delete on public.%1$I for each row execute function app.block_mutation()', t);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Audit trail — tamper-evident hash chain per organisation
-- -----------------------------------------------------------------------------
create index audit_logs_chain_idx on public.audit_logs (organisation_id, id desc);

create or replace function app.audit_context(p_event text, p_reason text default null) returns void
language sql as $$
  select set_config('sanqo.audit_event', coalesce(p_event, ''), true),
         set_config('sanqo.audit_reason', coalesce(p_reason, ''), true);
$$;

-- Actor: the signed-in user, or an explicit actor set by a service-role function.
create or replace function app.actor_id() returns uuid
language sql stable as $$
  select coalesce(auth.uid(), nullif(current_setting('sanqo.actor', true), '')::uuid)
$$;

create or replace function app.audit_hash(p_prev text, p_org uuid, p_actor uuid, p_event text, p_entity_type text,
  p_entity_id text, p_reason text, p_before jsonb, p_after jsonb, p_at timestamptz) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(convert_to(concat_ws('|', coalesce(p_prev, 'genesis'), p_org::text, p_actor::text,
    p_event, p_entity_type, p_entity_id, p_reason, p_before::text, p_after::text,
    to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')), 'UTF8'), 'sha256'), 'hex')
$$;

create or replace function app.write_audit(p_org uuid, p_event text, p_entity_type text, p_entity_id text,
  p_reason text, p_before jsonb, p_after jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_prev text;
  v_at timestamptz := clock_timestamp();
  v_actor uuid := app.actor_id();
  v_platform boolean := coalesce(current_setting('sanqo.platform_actor', true), '') = 'on';
begin
  -- Serialise writers per organisation so the chain is strictly ordered.
  perform pg_advisory_xact_lock(hashtextextended('sanqo-audit:' || coalesce(p_org::text, 'platform'), 0));
  select a.row_hash into v_prev from public.audit_logs a
   where a.organisation_id is not distinct from p_org order by a.id desc limit 1;
  insert into public.audit_logs (organisation_id, actor_id, actor_is_platform, event, entity_type, entity_id, reason,
                                 before_data, after_data, created_at, prev_hash, row_hash)
  values (p_org, v_actor, v_platform, p_event, p_entity_type, p_entity_id, p_reason, p_before, p_after, v_at, v_prev,
          app.audit_hash(v_prev, p_org, v_actor, p_event, p_entity_type, p_entity_id, p_reason, p_before, p_after, v_at));
end $$;

create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_org uuid;
  v_id text;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after := to_jsonb(new); end if;
  if tg_op = 'UPDATE' and (v_before - 'updated_at') = (v_after - 'updated_at') then
    return new;
  end if;
  -- Never copy secrets into the audit trail.
  v_before := v_before - 'token_hash';
  v_after := v_after - 'token_hash';
  v_org := coalesce(v_after ->> 'organisation_id', v_before ->> 'organisation_id',
                    case when tg_table_name = 'organisations' then coalesce(v_after ->> 'id', v_before ->> 'id') end)::uuid;
  v_id := coalesce(v_after ->> 'id', v_before ->> 'id', v_after ->> 'expense_id', v_before ->> 'expense_id',
                   v_after ->> 'user_id', v_before ->> 'user_id', v_after ->> 'feature_code', v_before ->> 'feature_code');
  perform app.write_audit(v_org,
    coalesce(nullif(current_setting('sanqo.audit_event', true), ''), tg_table_name || '.' || lower(tg_op)),
    tg_table_name, v_id, nullif(current_setting('sanqo.audit_reason', true), ''), v_before, v_after);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['organisations', 'organisation_settings', 'memberships', 'member_roles', 'roles',
    'invitations', 'departments', 'cost_centres', 'projects', 'organisation_entitlements',
    'organisation_feature_settings', 'subscriptions', 'expense_categories', 'exchange_rates', 'mileage_rates',
    'expense_policies', 'approval_workflows', 'approval_workflow_steps', 'approval_delegations', 'expenses',
    'mileage_details', 'documents', 'document_extractions', 'duplicate_flags', 'expense_comments', 'approval_steps',
    'approval_decisions', 'budgets', 'reimbursement_batches', 'reimbursement_items', 'retention_policies'] loop
    execute format('create trigger trg_audit_%1$s after insert or update or delete on public.%1$I for each row execute function app.audit_row()', t);
  end loop;
end $$;

-- Verify an organisation's audit chain. Returns the first broken row id, or null if intact.
create or replace function app.verify_audit_chain(p_org uuid) returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare r record; v_prev text := null;
begin
  for r in select * from public.audit_logs where organisation_id is not distinct from p_org order by id loop
    if r.prev_hash is distinct from v_prev
       or r.row_hash <> app.audit_hash(r.prev_hash, r.organisation_id, r.actor_id, r.event, r.entity_type, r.entity_id,
                                       r.reason, r.before_data, r.after_data, r.created_at) then
      return r.id;
    end if;
    v_prev := r.row_hash;
  end loop;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- Profiles are created for every new auth user (sign-up or invitation).
-- -----------------------------------------------------------------------------
create or replace function app.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, lower(coalesce(new.email, '')),
          left(coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), ''), 160))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger trg_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_auth_user();

create or replace function app.handle_auth_user_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.email is distinct from old.email then
    update public.profiles set email = lower(coalesce(new.email, '')) where id = new.id;
  end if;
  return new;
end $$;

create trigger trg_auth_user_email after update of email on auth.users
  for each row execute function app.handle_auth_user_email();

-- -----------------------------------------------------------------------------
-- Access helpers
-- -----------------------------------------------------------------------------
create or replace function app.jwt_aal() returns text
language sql stable as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1')
$$;

-- The caller's current organisation: their chosen active organisation if they are an
-- active member of it and it is not suspended, otherwise their earliest active membership.
-- Re-evaluated on every call, so removing or suspending a member takes effect immediately.
create or replace function app.current_org() returns uuid
language sql stable security definer set search_path = '' as $$
  select m.organisation_id
    from public.memberships m
    join public.organisations o on o.id = m.organisation_id and o.status = 'active'
    left join public.profiles p on p.id = m.user_id
   where m.user_id = auth.uid() and m.status = 'active'
   order by (m.organisation_id = p.active_organisation_id) desc nulls last, m.joined_at nulls last, m.created_at
   limit 1
$$;

create or replace function app.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.platform_admins pa
     cross join public.platform_settings ps
     where pa.user_id = auth.uid() and pa.is_active
       and (not ps.platform_admin_requires_mfa or app.jwt_aal() = 'aal2'))
$$;

-- True when the caller holds a permission in their current organisation. Permissions from
-- privileged roles count only after MFA (aal2) when the organisation requires it.
create or replace function app.has_permission(p_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.member_roles mr
      join public.memberships m on m.user_id = mr.user_id and m.organisation_id = mr.organisation_id and m.status = 'active'
      join public.roles r on r.id = mr.role_id
      join public.role_permissions rp on rp.role_id = r.id and rp.permission_code = p_code
      join public.organisation_settings s on s.organisation_id = mr.organisation_id
     where mr.user_id = auth.uid()
       and mr.organisation_id = app.current_org()
       and (not r.is_privileged or not s.mfa_required_for_privileged or app.jwt_aal() = 'aal2'))
$$;

-- Permission check for an explicit (actor, organisation) — used by service-role functions.
create or replace function app.user_has_permission(p_user uuid, p_org uuid, p_code text, p_aal text default 'aal1')
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.member_roles mr
      join public.memberships m on m.user_id = mr.user_id and m.organisation_id = mr.organisation_id and m.status = 'active'
      join public.organisations o on o.id = m.organisation_id and o.status = 'active'
      join public.roles r on r.id = mr.role_id
      join public.role_permissions rp on rp.role_id = r.id and rp.permission_code = p_code
      join public.organisation_settings s on s.organisation_id = mr.organisation_id
     where mr.user_id = p_user and mr.organisation_id = p_org
       and (not r.is_privileged or not s.mfa_required_for_privileged or p_aal = 'aal2'))
$$;

-- Feature entitlement from plan, with per-company platform overrides.
create or replace function app.feature_entitled(p_org uuid, p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when f.is_core then true
    when e.mode is not null and (e.expires_at is null or e.expires_at > now()) then e.mode = 'grant'
    else exists (select 1 from public.subscriptions s
                   join public.plan_features pf on pf.plan_code = s.plan_code and pf.feature_code = p_feature
                  where s.organisation_id = p_org)
  end
  from public.features f
  left join public.organisation_entitlements e on e.organisation_id = p_org and e.feature_code = f.code
  where f.code = p_feature
$$;

-- Effective availability = core OR (platform enabled AND entitled AND company enabled).
create or replace function app.feature_enabled(p_org uuid, p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select f.is_core or (f.platform_enabled and app.feature_entitled(p_org, f.code)
                         and coalesce(ofs.enabled, f.default_enabled))
      from public.features f
      left join public.organisation_feature_settings ofs on ofs.organisation_id = p_org and ofs.feature_code = f.code
     where f.code = p_feature), false)
$$;

-- full | read_only | suspended — derived from tenant status and subscription.
create or replace function app.org_access_state(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when o.id is null then 'suspended'
    when o.status <> 'active' then 'suspended'
    when s.organisation_id is null then 'read_only'
    when s.manual_override then 'full'
    when s.status = 'trialing' then case when s.trial_ends_at > now() then 'full' else 'read_only' end
    when s.status = 'active' then 'full'
    when s.status = 'past_due' then
      case when coalesce(s.past_due_since, now()) + make_interval(days => ps.past_due_grace_days) > now()
           then 'full' else 'read_only' end
    else 'read_only'
  end
  from (select p_org as id) x
  left join public.organisations o on o.id = x.id
  left join public.subscriptions s on s.organisation_id = x.id
  cross join public.platform_settings ps
$$;

-- Caller's active membership in their current organisation, or raise.
create or replace function app.require_member() returns public.memberships
language plpgsql stable security definer set search_path = '' as $$
declare v public.memberships; v_org uuid := app.current_org();
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  if v_org is null then
    raise exception 'You are not an active member of an organisation' using errcode = '42501';
  end if;
  select * into v from public.memberships where user_id = auth.uid() and organisation_id = v_org;
  return v;
end $$;

create or replace function app.require_permission(p_code text) returns public.memberships
language plpgsql stable security definer set search_path = '' as $$
declare v public.memberships;
begin
  v := app.require_member();
  if not app.has_permission(p_code) then
    raise exception 'Permission denied (%). Administrator roles require two-step verification.', p_code
      using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function app.require_writable(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_state text := app.org_access_state(p_org);
begin
  if v_state = 'suspended' then
    raise exception 'This organisation is suspended. Please contact Sanqo support.' using errcode = '42501';
  elsif v_state = 'read_only' then
    raise exception 'This workspace is read-only because the trial or subscription has ended. A company administrator can reactivate it under Billing.'
      using errcode = 'P0001';
  end if;
end $$;

create or replace function app.require_feature(p_org uuid, p_feature text) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.feature_enabled(p_org, p_feature) then
    raise exception 'The % feature is not enabled for this organisation', p_feature using errcode = 'P0001';
  end if;
end $$;

create or replace function app.require_platform_admin() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_platform_admin() then
    raise exception 'Platform administrator access (with two-step verification) is required' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

-- Users whose manager is the caller (direct reports) in the current organisation.
create or replace function app.my_reports() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.user_id from public.memberships m
   where m.organisation_id = app.current_org() and m.manager_user_id = auth.uid()
$$;

-- Users who currently delegate their approvals to the caller.
create or replace function app.my_delegators() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select d.delegator_user_id from public.approval_delegations d
   where d.organisation_id = app.current_org() and d.delegate_user_id = auth.uid()
     and d.revoked_at is null and now() >= d.starts_at and now() < d.ends_at
     and app.feature_enabled(d.organisation_id, 'advanced_approvals')
$$;

-- Expenses the caller is (or was) an approver for, directly or as an active delegate.
create or replace function app.expenses_i_approve() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.expense_id from public.approval_steps s
   where s.organisation_id = app.current_org()
     and (auth.uid() = any (s.eligible_user_ids)
          or s.eligible_user_ids && array(select app.my_delegators()))
  union
  select d.expense_id from public.approval_decisions d
   where d.organisation_id = app.current_org() and d.decided_by = auth.uid()
$$;

-- Single-expense visibility check for use inside functions (RLS policies use the same rules).
create or replace function app.can_view_expense(p_expense uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.expenses e
     where e.id = p_expense and e.organisation_id = app.current_org()
       and (e.employee_id = auth.uid()
            or app.has_permission('expenses.view_all')
            or (app.has_permission('expenses.view_team') and e.employee_id in (select app.my_reports()))
            or e.id in (select app.expenses_i_approve())))
$$;

-- -----------------------------------------------------------------------------
-- Expense integrity
-- -----------------------------------------------------------------------------
create or replace function app.expenses_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_seq bigint; v_prefix text;
begin
  if new.status <> 'draft' then
    raise exception 'Expenses must be created as drafts' using errcode = 'P0001';
  end if;
  update app.org_counters set expense_seq = expense_seq + 1
   where organisation_id = new.organisation_id returning expense_seq into v_seq;
  if v_seq is null then
    raise exception 'Organisation % is not provisioned', new.organisation_id;
  end if;
  select expense_reference_prefix, base_currency into v_prefix, new.base_currency
    from public.organisation_settings where organisation_id = new.organisation_id;
  new.reference_number := v_seq;
  new.reference := v_prefix || lpad(v_seq::text, 6, '0');
  new.reimbursement_status := 'not_applicable';
  new.current_round := 0;
  return new;
end $$;
create trigger trg_expenses_before_insert before insert on public.expenses
  for each row execute function app.expenses_before_insert();

create or replace function app.valid_status_transition(p_from public.expense_status, p_to public.expense_status)
returns boolean language sql immutable as $$
  select p_from = p_to or (p_from, p_to) in (
    ('draft', 'submitted'), ('draft', 'archived'),
    ('submitted', 'draft'),                -- withdrawn before any decision
    ('submitted', 'approved'), ('submitted', 'rejected'), ('submitted', 'changes_requested'),
    ('changes_requested', 'submitted'), ('changes_requested', 'archived'),
    ('approved', 'changes_requested')      -- reopened by finance before reimbursement
  )
$$;

create or replace function app.valid_reimbursement_transition(p_from public.reimbursement_status,
  p_to public.reimbursement_status) returns boolean language sql immutable as $$
  select p_from = p_to or (p_from, p_to) in (
    ('not_applicable', 'unpaid'), ('unpaid', 'not_applicable'),
    ('unpaid', 'scheduled'), ('scheduled', 'unpaid'), ('scheduled', 'paid')
  )
$$;

create or replace function app.expenses_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_editable boolean := old.status in ('draft', 'changes_requested');
begin
  if new.id <> old.id or new.organisation_id <> old.organisation_id
     or new.reference <> old.reference or new.reference_number <> old.reference_number
     or new.employee_id <> old.employee_id or new.created_by <> old.created_by
     or new.created_at <> old.created_at or new.base_currency <> old.base_currency then
    raise exception 'Expense identity fields are permanent' using errcode = 'P0001';
  end if;
  if not app.valid_status_transition(old.status, new.status) then
    raise exception 'Invalid status change % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  if not app.valid_reimbursement_transition(old.reimbursement_status, new.reimbursement_status) then
    raise exception 'Invalid reimbursement status change % -> %', old.reimbursement_status, new.reimbursement_status
      using errcode = 'P0001';
  end if;
  if old.reimbursement_status in ('scheduled', 'paid') and new.status <> old.status then
    raise exception 'An expense in a reimbursement batch cannot change status' using errcode = 'P0001';
  end if;
  if not v_editable and (
       new.description is distinct from old.description
    or new.amount_minor is distinct from old.amount_minor
    or new.tax_minor is distinct from old.tax_minor
    or new.currency is distinct from old.currency
    or new.fx_rate is distinct from old.fx_rate
    or new.base_amount_minor is distinct from old.base_amount_minor
    or new.expense_date is distinct from old.expense_date
    or new.merchant_id is distinct from old.merchant_id
    or new.merchant_name is distinct from old.merchant_name
    or new.category_id is distinct from old.category_id
    or new.paid_with is distinct from old.paid_with
    or new.expense_type is distinct from old.expense_type
    or new.department_id is distinct from old.department_id
    or new.cost_centre_id is distinct from old.cost_centre_id
    or new.project_id is distinct from old.project_id) then
    raise exception 'Submitted expense details are locked' using errcode = 'P0001';
  end if;
  if new.status = 'submitted' and old.status <> 'submitted' and (
       new.employee_confirmed_at is null or new.amount_minor is null or new.base_amount_minor is null
       or new.fx_rate is null or new.expense_date is null or new.category_id is null) then
    raise exception 'Expense is incomplete and cannot be submitted' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_expenses_before_update before update on public.expenses
  for each row execute function app.expenses_before_update();

create or replace function app.expenses_before_delete() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'Expenses cannot be deleted; archive drafts instead' using errcode = 'P0001';
end $$;
create trigger trg_expenses_before_delete before delete on public.expenses
  for each row execute function app.expenses_before_delete();

create or replace function app.categories_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Categories cannot be deleted; deactivate them instead' using errcode = 'P0001';
  end if;
  if old.is_other and (not new.is_active or not new.is_other) then
    raise exception 'The "Other" category must remain available' using errcode = 'P0001';
  end if;
  if not old.is_other and new.is_other then
    raise exception 'Only one "Other" category is allowed' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_categories_guard before update or delete on public.expense_categories
  for each row execute function app.categories_guard();

-- Nobody may decide on their own expense, directly or as a delegate.
create or replace function app.decisions_no_self_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.expenses e where e.id = new.expense_id
              and (e.employee_id = new.decided_by or e.employee_id = new.on_behalf_of)) then
    raise exception 'You cannot approve your own expense' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_decisions_no_self before insert on public.approval_decisions
  for each row execute function app.decisions_no_self_approval();

-- Usage counters only move forward.
create or replace function app.consume_quota(p_org uuid, p_metric text, p_limit bigint) returns bigint
language plpgsql security definer set search_path = '' as $$
declare v_used bigint; v_period date := date_trunc('month', now() at time zone 'UTC')::date;
begin
  insert into public.usage_counters (organisation_id, metric, period_start, used)
  values (p_org, p_metric, v_period, 1)
  on conflict (organisation_id, metric, period_start) do update set used = public.usage_counters.used + 1
  returning used into v_used;
  if p_limit is not null and v_used > p_limit then
    raise exception 'Monthly limit reached for % (% per month on your plan)', replace(p_metric, '_', ' '), p_limit
      using errcode = 'P0001';
  end if;
  return v_used;
end $$;

-- -----------------------------------------------------------------------------
-- Row Level Security — enabled on every table in the public schema.
-- -----------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Platform reference data: readable by every signed-in user.
create policy currencies_read on public.currencies for select to authenticated using (true);
create policy features_read on public.features for select to authenticated using (true);
create policy plans_read on public.plans for select to authenticated using (is_active or (select app.is_platform_admin()));
create policy plan_features_read on public.plan_features for select to authenticated using (true);
create policy permissions_read on public.permissions for select to authenticated using (true);
create policy platform_settings_read on public.platform_settings for select to authenticated using (true);

-- Profiles: yourself, and people who share your current organisation.
create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or exists (select 1 from public.memberships m
                     where m.user_id = profiles.id and m.organisation_id = (select app.current_org())));

-- Organisations: every organisation you are an active member of (for switching).
create policy organisations_read on public.organisations for select to authenticated
  using (exists (select 1 from public.memberships m
                  where m.organisation_id = organisations.id and m.user_id = (select auth.uid())
                    and m.status = 'active'));

-- Memberships: your own (all organisations) and your current organisation's directory.
create policy memberships_read on public.memberships for select to authenticated
  using (user_id = (select auth.uid()) or organisation_id = (select app.current_org()));

create policy member_roles_read on public.member_roles for select to authenticated
  using ((user_id = (select auth.uid()) and organisation_id = (select app.current_org()))
         or (organisation_id = (select app.current_org())
             and ((select app.has_permission('members.view')) or (select app.has_permission('org.view_audit')))));

create policy roles_read on public.roles for select to authenticated
  using (organisation_id is null or organisation_id = (select app.current_org()));
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);

-- Organisation-scoped reference data readable by any active member of the current organisation.
create policy settings_read on public.organisation_settings for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy departments_read on public.departments for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy cost_centres_read on public.cost_centres for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy projects_read on public.projects for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy categories_read on public.expense_categories for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy merchants_read on public.merchants for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy mileage_rates_read on public.mileage_rates for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy policies_read on public.expense_policies for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy workflows_read on public.approval_workflows for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy workflow_steps_read on public.approval_workflow_steps for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy feature_settings_read on public.organisation_feature_settings for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy exchange_rates_read on public.exchange_rates for select to authenticated
  using (organisation_id is null or organisation_id = (select app.current_org()));

create policy entitlements_read on public.organisation_entitlements for select to authenticated
  using (organisation_id = (select app.current_org())
         and ((select app.has_permission('org.manage_features')) or (select app.has_permission('org.manage_billing'))));
create policy subscriptions_read on public.subscriptions for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('org.manage_billing')));
create policy usage_read on public.usage_counters for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('org.manage_billing')));
create policy invitations_read on public.invitations for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('members.invite')));
create policy audit_read on public.audit_logs for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('org.view_audit')));
create policy retention_read on public.retention_policies for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('org.manage_retention')));

create policy delegations_read on public.approval_delegations for select to authenticated
  using (organisation_id = (select app.current_org())
         and (delegator_user_id = (select auth.uid()) or delegate_user_id = (select auth.uid())
              or (select app.has_permission('workflows.manage'))));

-- Expenses and everything hanging off them follow expense visibility.
create policy expenses_read on public.expenses for select to authenticated
  using (organisation_id = (select app.current_org()) and (
           employee_id = (select auth.uid())
        or (select app.has_permission('expenses.view_all'))
        or ((select app.has_permission('expenses.view_team')) and employee_id in (select app.my_reports()))
        or id in (select app.expenses_i_approve())));
create policy mileage_details_read on public.mileage_details for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy documents_read on public.documents for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy extractions_read on public.document_extractions for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy duplicate_flags_read on public.duplicate_flags for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy comments_read on public.expense_comments for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy approval_steps_read on public.approval_steps for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy approval_decisions_read on public.approval_decisions for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));

create policy budgets_read on public.budgets for select to authenticated
  using (organisation_id = (select app.current_org())
         and ((select app.has_permission('budgets.view')) or (select app.has_permission('budgets.manage'))
              or owner_user_id = (select auth.uid())));
create policy budget_alerts_read on public.budget_alerts for select to authenticated
  using (exists (select 1 from public.budgets b where b.id = budget_id));

create policy batches_read on public.reimbursement_batches for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('reimbursements.manage')));
create policy batch_items_read on public.reimbursement_items for select to authenticated
  using (organisation_id = (select app.current_org())
         and (employee_id = (select auth.uid()) or (select app.has_permission('reimbursements.manage'))));

create policy notifications_read on public.notifications for select to authenticated
  using (user_id = (select auth.uid())
         and (organisation_id is null or organisation_id = (select app.current_org())));
create policy notification_prefs_read on public.notification_preferences for select to authenticated
  using (user_id = (select auth.uid()) and organisation_id = (select app.current_org()));

-- Deliberately NO policies (service role / SECURITY DEFINER functions only):
--   platform_admins, platform_audit_events, stripe_events, notification_deliveries.
