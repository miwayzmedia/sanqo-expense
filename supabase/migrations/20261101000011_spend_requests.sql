-- =============================================================================
-- Sanqo Expense — 0011 Pre-spend requests & approvals, budget commitments
-- Language: PostgreSQL (plpgsql/sql)
--
-- Employees ask permission before spending. Requests follow an explicit state machine
-- (enforced by trigger), route through approval workflows (applies_to = 'spend_request')
-- or a line-manager/Finance default, and on final approval reserve a commitment against
-- budgets. Linked expenses consume the approval (no double counting: actual spend rises
-- by exactly what the outstanding commitment falls). Conventions as in 0005–0010:
-- SELECT-only for users, SECURITY DEFINER functions with an empty search_path,
-- SQLSTATE P0001 = business rule, 42501 = permission denied, P0002 = not found.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Feature, permissions, built-in roles
-- -----------------------------------------------------------------------------
insert into public.features (code, name, description, is_core, default_enabled, sort_order) values
  ('spend_requests', 'Pre-spend requests', 'Ask permission before spending. Approved amounts are reserved against budgets and claimed through expenses.',
   false, true, 125);
insert into public.plan_features (plan_code, feature_code)
select p, 'spend_requests' from unnest(array['trial', 'growth', 'business']) p
 where exists (select 1 from public.plans where code = p);

insert into public.permissions (code, description, feature_code, is_privileged) values
  ('spend_requests.create_own', 'Create, submit and track own spending requests', 'spend_requests', false),
  ('spend_requests.view_all', 'View every spending request and budget commitment', 'spend_requests', true),
  ('spend_requests.manage', 'End approved spending requests early and manage request rules', 'spend_requests', true);
update public.permissions set description = 'Approve, reject or return expenses and spending requests when assigned'
 where code = 'expenses.approve';

insert into public.role_permissions (role_id, permission_code)
select r.id, x.code from public.roles r
  cross join lateral (values ('spend_requests.create_own'), ('spend_requests.view_all'), ('spend_requests.manage')) x(code)
 where r.organisation_id is null and r.code in ('company_admin', 'finance_admin')
union all
select r.id, x.code from public.roles r
  cross join lateral (values ('spend_requests.create_own'), ('spend_requests.view_all')) x(code)
 where r.organisation_id is null and r.code = 'auditor'
union all
select r.id, 'spend_requests.create_own' from public.roles r
 where r.organisation_id is null and r.code in ('approver', 'employee')
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Company rules for requests
-- -----------------------------------------------------------------------------
alter table public.organisation_settings
  add column spend_request_validity_days smallint not null default 30 check (spend_request_validity_days between 1 and 365),
  add column spend_request_tolerance_pct smallint not null default 0 check (spend_request_tolerance_pct between 0 and 50),
  add column spend_request_overspend_action text not null default 'warn' check (spend_request_overspend_action in ('warn', 'block')),
  -- Default routing: add a Finance step at/above this base-currency amount (null = never).
  add column spend_request_finance_from_minor bigint check (spend_request_finance_from_minor is null or spend_request_finance_from_minor >= 0),
  add column spend_request_prefix text not null default 'SR-' check (spend_request_prefix ~ '^[A-Z0-9-]{1,12}$');

alter table app.org_counters add column spend_request_seq bigint not null default 0;

-- Workflows can now route spending requests too (never the default; no expense type).
alter table public.approval_workflows
  add column applies_to text not null default 'expense' check (applies_to in ('expense', 'spend_request')),
  add constraint approval_workflows_request_shape check (applies_to = 'expense' or (not is_default and expense_type is null));

-- -----------------------------------------------------------------------------
-- Tables
-- -----------------------------------------------------------------------------
create type public.spend_request_status as enum ('draft', 'submitted', 'pending_approval', 'changes_requested', 'approved',
  'rejected', 'withdrawn', 'partially_used', 'fully_used', 'expired');
create type public.spend_request_priority as enum ('low', 'normal', 'high', 'urgent');

create table public.spend_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  reference text not null,
  reference_number bigint not null,
  requester_id uuid not null,
  title text not null default '' check (length(title) <= 160),
  justification text not null default '' check (length(justification) <= 4000),
  notes text check (notes is null or length(notes) <= 2000),
  -- Estimate in the currency the money will be spent in
  currency char(3) not null references public.currencies(code),
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  -- Conversion to the organisation's base currency (frozen at submission)
  base_currency char(3) not null references public.currencies(code),
  fx_rate numeric(24, 12) check (fx_rate is null or fx_rate > 0),
  fx_rate_date date,
  fx_source text,
  base_amount_minor bigint check (base_amount_minor is null or base_amount_minor > 0),
  -- Set once on final approval
  approved_amount_minor bigint check (approved_amount_minor is null or approved_amount_minor > 0),
  approved_base_minor bigint check (approved_base_minor is null or approved_base_minor > 0),
  valid_until date,
  category_id uuid,
  department_id uuid,
  cost_centre_id uuid,
  project_id uuid,
  merchant_name text check (merchant_name is null or length(merchant_name) <= 200),
  expected_date date,
  priority public.spend_request_priority not null default 'normal',
  status public.spend_request_status not null default 'draft',
  current_round smallint not null default 0,
  flags jsonb not null default '[]'::jsonb check (jsonb_typeof(flags) = 'array'),
  submitted_at timestamptz,
  decided_at timestamptz,
  approved_at timestamptz,
  rejected_at timestamptz,
  withdrawn_at timestamptz,
  expired_at timestamptz,
  expiry_reminder_sent_at timestamptz,
  ended_reason text check (ended_reason is null or length(ended_reason) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, reference),
  unique (organisation_id, reference_number),
  unique (id, organisation_id),
  foreign key (requester_id, organisation_id) references public.memberships(user_id, organisation_id),
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id),
  foreign key (department_id, organisation_id) references public.departments(id, organisation_id),
  foreign key (cost_centre_id, organisation_id) references public.cost_centres(id, organisation_id),
  foreign key (project_id, organisation_id) references public.projects(id, organisation_id),
  check (currency <> base_currency or fx_rate is null or fx_rate = 1),
  check ((approved_amount_minor is null) = (approved_base_minor is null))
);
create index spend_requests_org_status_idx on public.spend_requests (organisation_id, status);
create index spend_requests_requester_idx on public.spend_requests (organisation_id, requester_id, created_at desc);
create index spend_requests_valid_until_idx on public.spend_requests (valid_until)
  where status in ('approved', 'partially_used', 'fully_used');

create table public.spend_request_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  request_id uuid not null,
  round smallint not null,
  step_order smallint not null,
  name text not null,
  source text not null default 'workflow' check (source in ('workflow', 'budget', 'default', 'threshold')),
  workflow_id uuid,
  approver_type public.approver_type not null,
  role_code text,
  approver_user_id uuid,
  required_approvals smallint not null default 1,
  eligible_user_ids uuid[] not null default '{}',
  escalated boolean not null default false,
  status public.approval_step_status not null default 'waiting',
  opened_at timestamptz,
  completed_at timestamptz,
  unique (request_id, round, step_order),
  unique (id, organisation_id),
  foreign key (request_id, organisation_id) references public.spend_requests(id, organisation_id)
);
create index spend_request_steps_open_idx on public.spend_request_steps using gin (eligible_user_ids) where status = 'open';

create table public.spend_request_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  request_id uuid not null,
  step_id uuid not null,
  round smallint not null,
  decided_by uuid not null references public.profiles(id),
  on_behalf_of uuid references public.profiles(id),
  decision public.approval_decision not null,
  comment text check (comment is null or length(comment) <= 2000),
  decided_at timestamptz not null default now(),
  foreign key (step_id, organisation_id) references public.spend_request_steps(id, organisation_id),
  foreign key (request_id, organisation_id) references public.spend_requests(id, organisation_id),
  check (decision = 'approved' or length(trim(coalesce(comment, ''))) > 0)
);
create index spend_request_decisions_request_idx on public.spend_request_decisions (request_id, decided_at);
create unique index spend_request_decisions_one_per_person on public.spend_request_decisions (step_id, decided_by);
create unique index spend_request_decisions_one_per_principal on public.spend_request_decisions
  (step_id, (coalesce(on_behalf_of, decided_by)));

create table public.spend_request_comments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  request_id uuid not null,
  author_id uuid not null references public.profiles(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  foreign key (request_id, organisation_id) references public.spend_requests(id, organisation_id)
);
create index spend_request_comments_idx on public.spend_request_comments (request_id, created_at);

-- Human-readable timeline (append-only). The audit chain records the full row changes.
create table public.spend_request_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  request_id uuid not null,
  event text not null check (event ~ '^[a-z_]{2,40}$'),
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (request_id, organisation_id) references public.spend_requests(id, organisation_id)
);
create index spend_request_events_idx on public.spend_request_events (request_id, created_at);

-- One commitment per approved request. amount_minor = approved amount in the base currency.
create table public.spend_commitments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  request_id uuid not null unique,
  currency char(3) not null references public.currencies(code),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'open' check (status in ('open', 'released')),
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_minor bigint check (released_minor is null or released_minor >= 0),
  release_reason text check (release_reason is null or length(release_reason) <= 1000),
  unique (id, organisation_id),
  foreign key (request_id, organisation_id) references public.spend_requests(id, organisation_id),
  check (status = 'open' or released_at is not null)
);
create index spend_commitments_open_idx on public.spend_commitments (organisation_id) where status = 'open';

alter table public.expenses add column spend_request_id uuid,
  add constraint expenses_spend_request_fk foreign key (spend_request_id, organisation_id)
    references public.spend_requests(id, organisation_id);
create index expenses_spend_request_idx on public.expenses (spend_request_id) where spend_request_id is not null;

-- -----------------------------------------------------------------------------
-- Integrity triggers
-- -----------------------------------------------------------------------------
create trigger trg_spend_requests_updated before update on public.spend_requests
  for each row execute function app.set_updated_at();

do $$
declare t text;
begin
  foreach t in array array['spend_request_decisions', 'spend_request_comments', 'spend_request_events'] loop
    execute format('create trigger trg_%1$s_immutable before update or delete on public.%1$I for each row execute function app.block_mutation()', t);
  end loop;
  foreach t in array array['spend_requests', 'spend_request_steps', 'spend_request_decisions', 'spend_request_comments',
    'spend_commitments'] loop
    execute format('create trigger trg_audit_%1$s after insert or update or delete on public.%1$I for each row execute function app.audit_row()', t);
  end loop;
end $$;

create or replace function app.spend_requests_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_seq bigint; v_prefix text;
begin
  if new.status <> 'draft' then raise exception 'Spending requests must be created as drafts' using errcode = 'P0001'; end if;
  update app.org_counters set spend_request_seq = spend_request_seq + 1
   where organisation_id = new.organisation_id returning spend_request_seq into v_seq;
  if v_seq is null then raise exception 'Organisation % is not provisioned', new.organisation_id; end if;
  select spend_request_prefix, base_currency into v_prefix, new.base_currency
    from public.organisation_settings where organisation_id = new.organisation_id;
  new.reference_number := v_seq;
  new.reference := v_prefix || lpad(v_seq::text, 6, '0');
  new.current_round := 0;
  new.approved_amount_minor := null;
  new.approved_base_minor := null;
  return new;
end $$;
create trigger trg_spend_requests_before_insert before insert on public.spend_requests
  for each row execute function app.spend_requests_before_insert();

-- The only allowed status changes. Everything else is rejected, whoever attempts it.
create or replace function app.valid_spend_request_transition(p_from public.spend_request_status,
  p_to public.spend_request_status) returns boolean language sql immutable as $$
  select p_from = p_to or (p_from, p_to) in (
    ('draft', 'submitted'), ('draft', 'withdrawn'),
    ('submitted', 'pending_approval'), ('submitted', 'approved'), ('submitted', 'rejected'),
    ('submitted', 'changes_requested'), ('submitted', 'withdrawn'),
    ('pending_approval', 'approved'), ('pending_approval', 'rejected'), ('pending_approval', 'changes_requested'),
    ('pending_approval', 'withdrawn'),
    ('changes_requested', 'submitted'), ('changes_requested', 'withdrawn'),
    ('approved', 'partially_used'), ('approved', 'fully_used'), ('approved', 'withdrawn'), ('approved', 'expired'),
    ('partially_used', 'approved'), ('partially_used', 'fully_used'), ('partially_used', 'expired'),
    ('fully_used', 'partially_used'), ('fully_used', 'approved'), ('fully_used', 'expired')
  )
$$;

create or replace function app.spend_requests_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_editable boolean := old.status in ('draft', 'changes_requested');
begin
  if new.id <> old.id or new.organisation_id <> old.organisation_id or new.reference <> old.reference
     or new.reference_number <> old.reference_number or new.requester_id <> old.requester_id
     or new.created_at <> old.created_at or new.base_currency <> old.base_currency then
    raise exception 'Spending request identity fields are permanent' using errcode = 'P0001';
  end if;
  if not app.valid_spend_request_transition(old.status, new.status) then
    raise exception 'Invalid spending request status change % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  if not v_editable and (
       new.title is distinct from old.title or new.justification is distinct from old.justification
    or new.notes is distinct from old.notes or new.currency is distinct from old.currency
    or new.amount_minor is distinct from old.amount_minor or new.fx_rate is distinct from old.fx_rate
    or new.base_amount_minor is distinct from old.base_amount_minor or new.category_id is distinct from old.category_id
    or new.department_id is distinct from old.department_id or new.cost_centre_id is distinct from old.cost_centre_id
    or new.project_id is distinct from old.project_id or new.merchant_name is distinct from old.merchant_name
    or new.expected_date is distinct from old.expected_date or new.priority is distinct from old.priority) then
    raise exception 'Submitted spending request details are locked' using errcode = 'P0001';
  end if;
  -- The approved amount is set exactly once, on final approval, and never changes afterwards.
  if (new.approved_amount_minor is distinct from old.approved_amount_minor
      or new.approved_base_minor is distinct from old.approved_base_minor)
     and not (old.approved_amount_minor is null and old.status in ('submitted', 'pending_approval') and new.status = 'approved') then
    raise exception 'The approved amount cannot be changed' using errcode = 'P0001';
  end if;
  if new.status = 'approved' and old.status in ('submitted', 'pending_approval')
     and (new.approved_amount_minor is null or new.valid_until is null) then
    raise exception 'An approval needs an approved amount and an end date' using errcode = 'P0001';
  end if;
  if new.status = 'submitted' and old.status <> 'submitted' and (
       length(trim(new.title)) = 0 or length(trim(new.justification)) = 0 or new.amount_minor is null
       or new.base_amount_minor is null or new.fx_rate is null or new.expected_date is null or new.category_id is null) then
    raise exception 'Spending request is incomplete and cannot be submitted' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_spend_requests_before_update before update on public.spend_requests
  for each row execute function app.spend_requests_before_update();

create or replace function app.spend_requests_before_delete() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then return old; end if;
  raise exception 'Spending requests cannot be deleted; withdraw them instead' using errcode = 'P0001';
end $$;
create trigger trg_spend_requests_before_delete before delete on public.spend_requests
  for each row execute function app.spend_requests_before_delete();

-- Nobody may decide on their own request, directly or as a delegate.
create or replace function app.request_decisions_no_self_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.spend_requests r where r.id = new.request_id
              and (r.requester_id = new.decided_by or r.requester_id = new.on_behalf_of)) then
    raise exception 'You cannot approve your own spending request' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_request_decisions_no_self before insert on public.spend_request_decisions
  for each row execute function app.request_decisions_no_self_approval();

-- Commitments: only open -> released, and the amount/request never change.
create or replace function app.spend_commitments_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then return old; end if;
    raise exception 'Commitments cannot be deleted; they are released instead' using errcode = 'P0001';
  end if;
  if new.request_id <> old.request_id or new.amount_minor <> old.amount_minor or new.currency <> old.currency
     or new.organisation_id <> old.organisation_id or (old.status = 'released' and new.status = 'open') then
    raise exception 'Commitments can only be released' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_spend_commitments_guard before update or delete on public.spend_commitments
  for each row execute function app.spend_commitments_guard();

-- The base currency cannot change once requests (or expenses, checked elsewhere) exist.
create or replace function app.settings_base_currency_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.base_currency <> old.base_currency and exists (select 1 from public.spend_requests
       where organisation_id = new.organisation_id and status <> 'draft') then
    raise exception 'The base currency cannot change after spending requests have been submitted' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_settings_base_currency_guard before update of base_currency on public.organisation_settings
  for each row execute function app.settings_base_currency_guard();

-- -----------------------------------------------------------------------------
-- Helpers: money text, usage, visibility
-- -----------------------------------------------------------------------------
-- "GBP 1,234.50" for messages written by the database (the UI formats amounts itself).
create or replace function app.format_minor(p_amount bigint, p_currency text) returns text
language sql stable security definer set search_path = '' as $$
  select p_currency || ' ' || case
    when p_amount is null then '—'
    when coalesce(app.minor_units(p_currency), 2) = 0 then trim(to_char(p_amount, 'FM999,999,999,999,990'))
    else trim(to_char(p_amount::numeric / power(10, coalesce(app.minor_units(p_currency), 2)),
         'FM999,999,999,999,990.' || repeat('0', coalesce(app.minor_units(p_currency), 2)))) end
$$;

-- What an expense uses of its request, in the request's currency. Same currency counts at face
-- value; other currencies are converted from the expense's base amount at the request's rate.
create or replace function app.expense_request_amount(p_exp public.expenses, p_req public.spend_requests) returns bigint
language sql stable security definer set search_path = '' as $$
  select case
    when p_exp.currency = p_req.currency then p_exp.amount_minor
    when p_exp.base_amount_minor is null or p_req.fx_rate is null then null
    when p_req.currency = p_req.base_currency then p_exp.base_amount_minor
    else app.convert_minor(p_exp.base_amount_minor, p_req.base_currency, p_req.currency, round(1 / p_req.fx_rate, 12)) end
$$;

-- Used so far (request currency): linked expenses that are submitted or approved.
create or replace function app.request_consumed(p_req public.spend_requests, p_exclude uuid default null) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(app.expense_request_amount(e, p_req)), 0)::bigint
    from public.expenses e
   where e.spend_request_id = p_req.id and e.organisation_id = p_req.organisation_id
     and e.status in ('submitted', 'approved') and e.id is distinct from p_exclude
$$;

-- Outstanding commitment in the base currency (0 once released or not yet approved).
-- p_extra (request currency) lets budget checks count an expense that is about to be submitted.
create or replace function app.commitment_outstanding(p_c public.spend_commitments, p_exclude uuid default null,
  p_extra bigint default 0) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case when p_c.status = 'open' and r.status in ('approved', 'partially_used', 'fully_used') then
             app.convert_minor(greatest(r.approved_amount_minor - app.request_consumed(r, p_exclude) - coalesce(p_extra, 0), 0),
                               r.currency, r.base_currency, r.fx_rate)
           else 0 end
      from public.spend_requests r where r.id = p_c.request_id), 0)
$$;

create or replace function app.request_in_budget(p_req public.spend_requests, p_budget public.budgets) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_req.organisation_id = p_budget.organisation_id and p_budget.is_active is not false
     and p_req.base_currency = p_budget.currency
     and p_req.expected_date between p_budget.period_start and p_budget.period_end
     and ((p_budget.scope_type = 'organisation')
       or (p_budget.scope_type = 'department' and p_req.department_id = p_budget.scope_id)
       or (p_budget.scope_type = 'cost_centre' and p_req.cost_centre_id = p_budget.scope_id)
       or (p_budget.scope_type = 'project' and p_req.project_id = p_budget.scope_id)
       or (p_budget.scope_type = 'category' and p_req.category_id = p_budget.scope_id))
$$;

-- Outstanding request commitments inside a budget's scope and period.
create or replace function app.commitments_in_budget(p_budget public.budgets, p_exclude uuid default null,
  p_consume_request uuid default null, p_consume_amount bigint default 0) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(app.commitment_outstanding(c, p_exclude,
           case when c.request_id = p_consume_request then p_consume_amount else 0 end)), 0)::bigint
    from public.spend_commitments c
    join public.spend_requests r on r.id = c.request_id
   where c.organisation_id = p_budget.organisation_id and c.status = 'open'
     and r.base_currency = p_budget.currency
     and r.expected_date between p_budget.period_start and p_budget.period_end
     and ((p_budget.scope_type = 'organisation')
       or (p_budget.scope_type = 'department' and r.department_id = p_budget.scope_id)
       or (p_budget.scope_type = 'cost_centre' and r.cost_centre_id = p_budget.scope_id)
       or (p_budget.scope_type = 'project' and r.project_id = p_budget.scope_id)
       or (p_budget.scope_type = 'category' and r.category_id = p_budget.scope_id))
$$;

-- Requests the caller is (or was) an approver for, directly or as an active delegate.
create or replace function app.requests_i_approve() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.request_id from public.spend_request_steps s
   where s.organisation_id = app.current_org()
     and (auth.uid() = any (s.eligible_user_ids) or s.eligible_user_ids && array(select app.my_delegators()))
  union
  select d.request_id from public.spend_request_decisions d
   where d.organisation_id = app.current_org() and d.decided_by = auth.uid()
$$;

-- Requests behind expenses the caller approves (so approvers can open the pre-approval).
create or replace function app.requests_linked_to_my_approvals() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select e.spend_request_id from public.expenses e
   where e.organisation_id = app.current_org() and e.spend_request_id is not null
     and e.id in (select app.expenses_i_approve())
$$;

create or replace function app.can_view_request(p_request uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.spend_requests r
     where r.id = p_request and r.organisation_id = app.current_org()
       and (r.requester_id = auth.uid()
            or app.has_permission('spend_requests.view_all')
            or (app.has_permission('expenses.view_team') and r.requester_id in (select app.my_reports()))
            or r.id in (select app.requests_i_approve())
            or r.id in (select app.requests_linked_to_my_approvals())))
$$;

-- Usage figures for one request the caller can see (null otherwise).
create or replace function app.request_usage(p_request uuid, out consumed_minor bigint, out remaining_minor bigint,
  out outstanding_base_minor bigint, out linked_count integer, out limit_minor bigint, out commitment_status text)
language plpgsql stable security definer set search_path = '' as $$
declare r public.spend_requests; c public.spend_commitments; v_tol smallint;
begin
  if not app.can_view_request(p_request) then return; end if;
  select * into r from public.spend_requests where id = p_request;
  select * into c from public.spend_commitments where request_id = p_request;
  consumed_minor := app.request_consumed(r);
  remaining_minor := case when r.approved_amount_minor is null then null else r.approved_amount_minor - consumed_minor end;
  outstanding_base_minor := case when c.id is null then 0 else app.commitment_outstanding(c) end;
  select count(*) into linked_count from public.expenses e where e.spend_request_id = r.id and e.status <> 'archived';
  select spend_request_tolerance_pct into v_tol from public.organisation_settings where organisation_id = r.organisation_id;
  limit_minor := case when r.approved_amount_minor is null then null
                      else r.approved_amount_minor + round(r.approved_amount_minor * v_tol / 100.0)::bigint end;
  commitment_status := c.status;
end $$;

create or replace function app.request_event(p_req public.spend_requests, p_event text, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.spend_request_events (organisation_id, request_id, event, detail, actor_id)
  values (p_req.organisation_id, p_req.id, p_event, coalesce(p_detail, '{}'::jsonb), app.actor_id());
$$;

create or replace function app.lock_request(p_request uuid) returns public.spend_requests
language plpgsql security definer set search_path = '' as $$
declare v public.spend_requests;
begin
  select * into v from public.spend_requests where id = p_request and organisation_id = app.current_org() for update;
  if v.id is null then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- Budgets: actual spend + outstanding commitments
-- -----------------------------------------------------------------------------
-- Expense part only (submitted + approved, base currency) — the original definition.
create or replace function app.budget_expenses(p_budget public.budgets, p_exclude uuid default null) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(e.base_amount_minor), 0)::bigint from public.expenses e
   where e.organisation_id = p_budget.organisation_id and e.status in ('submitted', 'approved')
     and e.id is distinct from p_exclude and e.base_currency = p_budget.currency
     and e.expense_date between p_budget.period_start and p_budget.period_end
     and ((p_budget.scope_type = 'organisation')
       or (p_budget.scope_type = 'department' and e.department_id = p_budget.scope_id)
       or (p_budget.scope_type = 'cost_centre' and e.cost_centre_id = p_budget.scope_id)
       or (p_budget.scope_type = 'project' and e.project_id = p_budget.scope_id)
       or (p_budget.scope_type = 'category' and e.category_id = p_budget.scope_id))
$$;

-- Committed = actual spend (submitted + approved expenses) + outstanding pre-spend commitments.
-- With no requests this is exactly the original figure.
create or replace function app.budget_committed(p_budget public.budgets, p_exclude uuid default null) returns bigint
language sql stable security definer set search_path = '' as $$
  select app.budget_expenses(p_budget, p_exclude) + app.commitments_in_budget(p_budget, p_exclude)
$$;

-- An expense drawing on a request reduces that request's commitment by what it uses, so the
-- check counts it once (in actual spend) rather than twice.
create or replace function app.evaluate_budgets(p_exp public.expenses) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_flags jsonb := '[]'::jsonb; b public.budgets; v_committed bigint; v_after bigint; v_req public.spend_requests;
        v_use bigint := 0;
begin
  if not app.feature_enabled(p_exp.organisation_id, 'budgets') or p_exp.base_amount_minor is null then
    return v_flags;
  end if;
  if p_exp.spend_request_id is not null then
    select * into v_req from public.spend_requests where id = p_exp.spend_request_id;
    v_use := coalesce(app.expense_request_amount(p_exp, v_req), 0);
  end if;
  for b in select * from app.matching_budgets(p_exp) loop
    v_committed := app.budget_expenses(b, p_exp.id)
                 + app.commitments_in_budget(b, p_exp.id, p_exp.spend_request_id, v_use);
    v_after := v_committed + p_exp.base_amount_minor;
    if v_after > b.amount_minor then
      v_flags := v_flags || app.flag('budget', 'over_budget',
        case b.over_budget_action when 'block' then 'block' else 'warn' end,
        format('Exceeds the "%s" budget.', b.name),
        jsonb_build_object('budget_id', b.id, 'action', b.over_budget_action, 'budget_minor', b.amount_minor,
                           'committed_minor', v_committed));
    end if;
  end loop;
  return v_flags;
end $$;

create or replace function app.request_matching_budgets(p_req public.spend_requests) returns setof public.budgets
language sql stable security definer set search_path = '' as $$
  select b.* from public.budgets b
   where b.organisation_id = p_req.organisation_id and b.is_active and app.request_in_budget(p_req, b)
$$;

-- Serialise budget checks: two approvals (or submissions) against the same budget wait for each
-- other, so a "block" budget cannot be overspent by approving two requests at the same moment.
-- Locks are taken in budget-id order to avoid deadlocks, and the check runs in a later statement.
create or replace function app.lock_request_budgets(p_req public.spend_requests) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  for v in select b.id from app.request_matching_budgets(p_req) b order by b.id loop
    perform pg_advisory_xact_lock(hashtextextended('sanqo-budget:' || v::text, 0));
  end loop;
end $$;

-- Budget check for a request (it has no commitment yet): would approving it exceed a budget?
create or replace function app.evaluate_request_budgets(p_req public.spend_requests) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_flags jsonb := '[]'::jsonb; b public.budgets; v_committed bigint;
begin
  if not app.feature_enabled(p_req.organisation_id, 'budgets') or p_req.base_amount_minor is null then return v_flags; end if;
  for b in select * from app.request_matching_budgets(p_req) loop
    v_committed := app.budget_committed(b);
    if v_committed + p_req.base_amount_minor > b.amount_minor then
      v_flags := v_flags || app.flag('budget', 'over_budget',
        case b.over_budget_action when 'block' then 'block' else 'warn' end,
        format('Would exceed the "%s" budget (%s already spent or committed of %s).', b.name,
               app.format_minor(v_committed, b.currency), app.format_minor(b.amount_minor, b.currency)),
        jsonb_build_object('budget_id', b.id, 'action', b.over_budget_action, 'budget_minor', b.amount_minor,
                           'committed_minor', v_committed));
    end if;
  end loop;
  return v_flags;
end $$;

create or replace function app.fire_request_budget_alerts(p_req public.spend_requests) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.budgets; v_committed bigint; v_pct integer; v_inserted uuid; v_user uuid;
begin
  if not app.feature_enabled(p_req.organisation_id, 'budgets') then return; end if;
  for b in select * from app.request_matching_budgets(p_req) loop
    v_committed := app.budget_committed(b);
    foreach v_pct in array array[b.alert_threshold_pct::integer, 100] loop
      continue when v_committed * 100 < b.amount_minor * v_pct;
      v_inserted := null;
      insert into public.budget_alerts (organisation_id, budget_id, threshold_pct, committed_minor, triggered_by_expense)
      values (b.organisation_id, b.id, v_pct, v_committed, null)
      on conflict (budget_id, threshold_pct) do nothing returning id into v_inserted;
      if v_inserted is not null then
        for v_user in
          select distinct u from (
            select b.owner_user_id as u
            union
            select m.user_id from public.memberships m
              join public.member_roles mr on mr.user_id = m.user_id and mr.organisation_id = m.organisation_id
              join public.role_permissions rp on rp.role_id = mr.role_id and rp.permission_code = 'budgets.manage'
             where m.organisation_id = b.organisation_id and m.status = 'active') x
           where u is not null
        loop
          perform app.notify(b.organisation_id, v_user, 'budget.threshold',
            case when v_pct >= 100 then 'Budget exceeded: ' || b.name else 'Budget ' || v_pct || '% used: ' || b.name end,
            format('Spent and committed is %s%% of the budget (including pre-approved spending).',
                   round(v_committed * 100.0 / b.amount_minor)), '/budgets', null);
        end loop;
      end if;
    end loop;
  end loop;
end $$;

-- Display figures for one budget (committed = expenses only, kept for compatibility).
drop function if exists public.budget_status();
drop function if exists app.budget_spend(public.budgets);
create function app.budget_spend(p_budget public.budgets, out committed bigint, out approved bigint,
  out reimbursed bigint, out requests bigint)
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(e.base_amount_minor), 0)::bigint,
         coalesce(sum(e.base_amount_minor) filter (where e.status = 'approved'), 0)::bigint,
         coalesce(sum(e.base_amount_minor) filter (where e.reimbursement_status = 'paid'), 0)::bigint,
         case when p_budget.organisation_id = app.current_org() then app.commitments_in_budget(p_budget) else 0 end
    from public.expenses e
   where e.organisation_id = p_budget.organisation_id and p_budget.organisation_id = app.current_org()
     and e.status in ('submitted', 'approved')
     and e.base_currency = p_budget.currency
     and e.expense_date between p_budget.period_start and p_budget.period_end
     and ((p_budget.scope_type = 'organisation')
       or (p_budget.scope_type = 'department' and e.department_id = p_budget.scope_id)
       or (p_budget.scope_type = 'cost_centre' and e.cost_centre_id = p_budget.scope_id)
       or (p_budget.scope_type = 'project' and e.project_id = p_budget.scope_id)
       or (p_budget.scope_type = 'category' and e.category_id = p_budget.scope_id))
$$;

-- Budget vs actual. committed_minor = actual spend (submitted + approved expenses);
-- request_committed_minor = outstanding pre-approved spending; remaining_minor = available.
create function public.budget_status() returns table (
  budget_id uuid, name text, scope_type public.budget_scope, scope_id uuid, scope_name text, period_start date,
  period_end date, currency char(3), amount_minor bigint, committed_minor bigint, approved_minor bigint,
  reimbursed_minor bigint, remaining_minor bigint, used_pct numeric, alert_threshold_pct smallint,
  over_budget_action public.budget_action, owner_user_id uuid, is_active boolean, request_committed_minor bigint)
language sql stable security invoker set search_path = '' as $$
  select b.id, b.name, b.scope_type, b.scope_id,
         case b.scope_type when 'organisation' then 'Whole company'
           when 'department' then (select d.name from public.departments d where d.id = b.scope_id)
           when 'cost_centre' then (select c.code || ' · ' || c.name from public.cost_centres c where c.id = b.scope_id)
           when 'project' then (select p.code || ' · ' || p.name from public.projects p where p.id = b.scope_id)
           when 'category' then (select c.name from public.expense_categories c where c.id = b.scope_id) end,
         b.period_start, b.period_end, b.currency, b.amount_minor, x.committed, x.approved, x.reimbursed,
         b.amount_minor - x.committed - x.requests, round((x.committed + x.requests) * 100.0 / b.amount_minor, 1),
         b.alert_threshold_pct, b.over_budget_action, b.owner_user_id, b.is_active, x.requests
    from public.budgets b
    cross join lateral app.budget_spend(b) x
   order by b.is_active desc, b.period_start desc, b.name
$$;

-- Open commitments inside one budget, for people who may see every request.
create or replace function public.budget_commitments(p_budget_id uuid) returns table (
  request_id uuid, reference text, title text, requester_name text, status public.spend_request_status,
  expected_date date, valid_until date, approved_base_minor bigint, outstanding_minor bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; b public.budgets;
begin
  v_me := app.require_permission('spend_requests.view_all');
  select * into b from public.budgets where id = p_budget_id and organisation_id = v_me.organisation_id;
  if b.id is null then raise exception 'Budget not found' using errcode = 'P0002'; end if;
  return query
    select r.id, r.reference, r.title, p.full_name, r.status, r.expected_date, r.valid_until, r.approved_base_minor,
           app.commitment_outstanding(c)
      from public.spend_commitments c
      join public.spend_requests r on r.id = c.request_id
      left join public.profiles p on p.id = r.requester_id
     where c.organisation_id = b.organisation_id and c.status = 'open' and app.request_in_budget(r, b)
       and app.commitment_outstanding(c) > 0
     order by r.expected_date, r.reference;
end $$;

-- -----------------------------------------------------------------------------
-- Routing (reuses workflows, approver resolution rules and delegations)
-- -----------------------------------------------------------------------------
-- Expense routing must never pick a spending-request workflow.
create or replace function app.select_workflow(p_exp public.expenses) returns uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.approval_workflows w
   where w.organisation_id = p_exp.organisation_id and w.is_active and w.applies_to = 'expense'
     and (w.is_default or (
          app.feature_enabled(p_exp.organisation_id, 'advanced_approvals')
      and (w.min_amount_minor is null or p_exp.base_amount_minor >= w.min_amount_minor)
      and (w.max_amount_minor is null or p_exp.base_amount_minor < w.max_amount_minor)
      and (cardinality(w.category_ids) = 0 or p_exp.category_id = any (w.category_ids))
      -- Department routing uses the employee's own department when it is set (not the employee's choice).
      and (cardinality(w.department_ids) = 0 or coalesce((select m.department_id from public.memberships m
             where m.organisation_id = p_exp.organisation_id and m.user_id = p_exp.employee_id), p_exp.department_id) = any (w.department_ids))
      and (w.expense_type is null or w.expense_type = p_exp.expense_type)))
   order by w.is_default, w.priority, w.created_at
   limit 1
$$;

create or replace function app.select_request_workflow(p_req public.spend_requests) returns uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.approval_workflows w
   where w.organisation_id = p_req.organisation_id and w.is_active and w.applies_to = 'spend_request'
     and app.feature_enabled(p_req.organisation_id, 'advanced_approvals')
     and (w.min_amount_minor is null or p_req.base_amount_minor >= w.min_amount_minor)
     and (w.max_amount_minor is null or p_req.base_amount_minor < w.max_amount_minor)
     and (cardinality(w.category_ids) = 0 or p_req.category_id = any (w.category_ids))
     and (cardinality(w.department_ids) = 0 or coalesce((select m.department_id from public.memberships m
            where m.organisation_id = p_req.organisation_id and m.user_id = p_req.requester_id), p_req.department_id) = any (w.department_ids))
   order by w.priority, w.created_at
   limit 1
$$;

create or replace function app.resolve_request_approvers(p_step public.spend_request_steps, p_req public.spend_requests,
  out eligible uuid[], out escalated boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_candidate uuid;
begin
  escalated := false;
  if p_step.approver_type = 'manager' then
    select manager_user_id into v_candidate from public.memberships
     where organisation_id = p_req.organisation_id and user_id = p_req.requester_id;
    eligible := array_remove(array[v_candidate], null);
  elsif p_step.approver_type = 'user' then
    eligible := array[p_step.approver_user_id];
  elsif p_step.approver_type = 'cost_centre_owner' then
    select owner_user_id into v_candidate from public.cost_centres where id = p_req.cost_centre_id;
    eligible := array_remove(array[v_candidate], null);
  else
    eligible := app.approvers_with_role(p_req.organisation_id, p_step.role_code, p_req.requester_id);
  end if;
  eligible := coalesce((select array_agg(u) from unnest(eligible) u
                         where u <> p_req.requester_id
                           and app.user_has_permission(u, p_req.organisation_id, 'expenses.approve', 'aal2')), '{}');
  if cardinality(eligible) = 0 then
    escalated := true;
    eligible := app.approvers_with_role(p_req.organisation_id, 'finance_admin', p_req.requester_id)
             || app.approvers_with_role(p_req.organisation_id, 'company_admin', p_req.requester_id);
    eligible := coalesce((select array_agg(distinct u) from unnest(eligible) u), '{}');
  end if;
  if cardinality(eligible) = 0 then
    raise exception 'Nobody else in your company can approve this request yet. Ask your administrator to add an approver.'
      using errcode = 'P0001';
  end if;
end $$;

create or replace function app.open_request_step(p_step_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_step public.spend_request_steps; v_req public.spend_requests; v_res record; v_user uuid; v_name text;
begin
  select * into v_step from public.spend_request_steps where id = p_step_id for update;
  select * into v_req from public.spend_requests where id = v_step.request_id;
  select * into v_res from app.resolve_request_approvers(v_step, v_req);
  update public.spend_request_steps set status = 'open', opened_at = now(), eligible_user_ids = v_res.eligible,
         escalated = v_res.escalated, required_approvals = least(required_approvals, cardinality(v_res.eligible))
   where id = v_step.id;
  select full_name into v_name from public.profiles where id = v_req.requester_id;
  foreach v_user in array v_res.eligible loop
    perform app.notify(v_req.organisation_id, v_user, 'spend_request.approval_requested',
      'Spending request to approve: ' || v_req.reference,
      coalesce(nullif(v_name, ''), 'A colleague') || ' asks to spend ' || app.format_minor(v_req.amount_minor, v_req.currency)
        || ' on "' || left(v_req.title, 100) || '" (' || v_step.name || ').',
      '/spending-requests/' || v_req.id, null);
  end loop;
  for v_user in
    select distinct d.delegate_user_id from public.approval_delegations d
     where d.organisation_id = v_req.organisation_id and d.delegator_user_id = any (v_res.eligible)
       and d.revoked_at is null and now() >= d.starts_at and now() < d.ends_at
       and d.delegate_user_id <> v_req.requester_id and not (d.delegate_user_id = any (v_res.eligible))
       and app.feature_enabled(v_req.organisation_id, 'advanced_approvals')
  loop
    perform app.notify(v_req.organisation_id, v_user, 'spend_request.approval_requested',
      'Spending request to approve (delegated): ' || v_req.reference,
      'You can decide on ' || v_req.reference || ' on behalf of a colleague.', '/spending-requests/' || v_req.id, null);
  end loop;
end $$;

create or replace function app.start_request_approval(p_req public.spend_requests, p_round smallint) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_wf uuid; v_count integer; v_first uuid; v_from bigint;
begin
  v_wf := app.select_request_workflow(p_req);
  if v_wf is not null then
    insert into public.spend_request_steps (organisation_id, request_id, round, step_order, name, source, workflow_id,
                                            approver_type, role_code, approver_user_id, required_approvals)
    select p_req.organisation_id, p_req.id, p_round, s.step_order, s.name, 'workflow', s.workflow_id, s.approver_type,
           s.role_code, s.approver_user_id, s.required_approvals
      from public.approval_workflow_steps s where s.workflow_id = v_wf;
    get diagnostics v_count = row_count;
  else
    v_count := 0;
  end if;
  if v_count = 0 then
    insert into public.spend_request_steps (organisation_id, request_id, round, step_order, name, source, approver_type)
    values (p_req.organisation_id, p_req.id, p_round, 1, 'Line manager', 'default', 'manager');
    v_count := 1;
    select spend_request_finance_from_minor into v_from from public.organisation_settings where organisation_id = p_req.organisation_id;
    if v_from is not null and p_req.base_amount_minor >= v_from then
      insert into public.spend_request_steps (organisation_id, request_id, round, step_order, name, source, approver_type, role_code)
      values (p_req.organisation_id, p_req.id, p_round, 2, 'Finance', 'threshold', 'role', 'finance_admin');
      v_count := 2;
    end if;
  end if;
  if exists (select 1 from jsonb_array_elements(p_req.flags) f where f ->> 'source' = 'budget' and f ->> 'action' = 'extra_approval') then
    insert into public.spend_request_steps (organisation_id, request_id, round, step_order, name, source, approver_type, role_code)
    select p_req.organisation_id, p_req.id, p_round, coalesce(max(step_order), 0) + 1, 'Finance (over budget)', 'budget', 'role', 'finance_admin'
      from public.spend_request_steps where request_id = p_req.id and round = p_round;
    v_count := v_count + 1;
  end if;
  select id into v_first from public.spend_request_steps where request_id = p_req.id and round = p_round order by step_order limit 1;
  perform app.open_request_step(v_first);
  return v_count;
end $$;

-- -----------------------------------------------------------------------------
-- Requester functions
-- -----------------------------------------------------------------------------
-- Create or update a draft (or a request returned for changes) owned by the caller.
-- p keys: title, justification, notes, currency, amount_minor, category_id, department_id, cost_centre_id,
--         project_id, expected_date, merchant_name, priority
create or replace function public.save_spend_request(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_r public.spend_requests; v_base text; v_currency text;
        v_cat uuid := nullif(p ->> 'category_id', '')::uuid; v_dept uuid; v_cc uuid;
        v_proj uuid := nullif(p ->> 'project_id', '')::uuid; v_amount bigint := nullif(p ->> 'amount_minor', '')::bigint;
        v_date date := nullif(p ->> 'expected_date', '')::date;
begin
  v_me := app.require_permission('spend_requests.create_own');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'spend_requests');
  select base_currency into v_base from public.organisation_settings where organisation_id = v_org;
  if p_id is null then
    perform app.audit_context('spend_request.draft_created');
    insert into public.spend_requests (organisation_id, requester_id, currency, base_currency, department_id, cost_centre_id)
    values (v_org, auth.uid(), v_base, v_base, v_me.department_id, v_me.cost_centre_id) returning * into v_r;
    perform app.request_event(v_r, 'created');
  else
    v_r := app.lock_request(p_id);
    if v_r.requester_id <> auth.uid() then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
    if v_r.status not in ('draft', 'changes_requested') then
      raise exception 'This spending request can no longer be edited' using errcode = 'P0001';
    end if;
    perform app.audit_context('spend_request.draft_updated');
  end if;

  v_dept := case when p ? 'department_id' then nullif(p ->> 'department_id', '')::uuid else v_r.department_id end;
  v_cc := case when p ? 'cost_centre_id' then nullif(p ->> 'cost_centre_id', '')::uuid else v_r.cost_centre_id end;
  if v_cat is not null and not exists (select 1 from public.expense_categories where id = v_cat and organisation_id = v_org and is_active) then
    raise exception 'Please choose an active category' using errcode = 'P0001';
  end if;
  if v_dept is not null and not exists (select 1 from public.departments where id = v_dept and organisation_id = v_org) then
    raise exception 'Unknown department' using errcode = 'P0001';
  end if;
  if v_cc is not null and not exists (select 1 from public.cost_centres where id = v_cc and organisation_id = v_org) then
    raise exception 'Unknown cost centre' using errcode = 'P0001';
  end if;
  if v_proj is not null then
    perform app.require_feature(v_org, 'projects');
    if not exists (select 1 from public.projects where id = v_proj and organisation_id = v_org and is_active) then
      raise exception 'Please choose an active project' using errcode = 'P0001';
    end if;
  end if;
  v_currency := upper(coalesce(nullif(p ->> 'currency', ''), v_r.currency));
  if not exists (select 1 from public.currencies where code = v_currency and is_active) then
    raise exception 'Unsupported currency' using errcode = 'P0001';
  end if;
  if v_currency <> v_base then perform app.require_feature(v_org, 'multi_currency'); end if;
  if v_amount is not null and v_amount <= 0 then raise exception 'The amount must be more than zero' using errcode = 'P0001'; end if;
  if v_date is not null and (v_date < app.org_today(v_org) - 366 or v_date > app.org_today(v_org) + 731) then
    raise exception 'The expected spending date must be within the next two years' using errcode = 'P0001';
  end if;

  update public.spend_requests set
    title = left(trim(coalesce(p ->> 'title', title)), 160),
    justification = left(trim(coalesce(p ->> 'justification', justification)), 4000),
    notes = case when p ? 'notes' then nullif(left(trim(coalesce(p ->> 'notes', '')), 2000), '') else notes end,
    currency = v_currency, amount_minor = v_amount, category_id = v_cat, department_id = v_dept, cost_centre_id = v_cc,
    project_id = v_proj, expected_date = v_date,
    merchant_name = nullif(left(trim(coalesce(p ->> 'merchant_name', '')), 200), ''),
    priority = coalesce(nullif(p ->> 'priority', '')::public.spend_request_priority, priority),
    -- Indicative conversion while editing; fixed again on submission.
    fx_rate = null, fx_rate_date = null, fx_source = null, base_amount_minor = null
   where id = v_r.id;
  return v_r.id;
exception
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Please check the values entered (dates, amounts and numbers)' using errcode = 'P0001';
end $$;

create or replace function public.submit_spend_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests; v_fx record; v_today date; v_flags jsonb; v_block jsonb;
        v_round smallint; v_steps integer; v_base bigint;
begin
  v_me := app.require_permission('spend_requests.create_own');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'spend_requests');
  v_r := app.lock_request(p_id);
  if v_r.requester_id <> auth.uid() then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  if v_r.status not in ('draft', 'changes_requested') then raise exception 'This spending request has already been submitted' using errcode = 'P0001'; end if;
  if length(trim(v_r.title)) = 0 then raise exception 'Please give the request a title' using errcode = 'P0001'; end if;
  if length(trim(v_r.justification)) < 10 then
    raise exception 'Please explain the business reason (at least 10 characters)' using errcode = 'P0001';
  end if;
  if v_r.amount_minor is null then raise exception 'Please enter the estimated amount' using errcode = 'P0001'; end if;
  if v_r.expected_date is null then raise exception 'Please enter when you expect to spend the money' using errcode = 'P0001'; end if;
  if v_r.category_id is null or not exists (select 1 from public.expense_categories where id = v_r.category_id and is_active) then
    raise exception 'Please choose a category' using errcode = 'P0001';
  end if;
  if v_r.currency <> v_r.base_currency then perform app.require_feature(v_r.organisation_id, 'multi_currency'); end if;
  if v_r.project_id is not null then perform app.require_feature(v_r.organisation_id, 'projects'); end if;

  -- Freeze the conversion: the expected date's rate, or today's if the date is in the future.
  v_today := app.org_today(v_r.organisation_id);
  select * into v_fx from app.find_fx_rate(v_r.organisation_id, v_r.currency, v_r.base_currency, least(v_r.expected_date, v_today));
  if v_fx.rate is null then
    raise exception 'No exchange rate is available for % yet. Ask Finance to add one.', v_r.currency using errcode = 'P0001';
  end if;
  v_base := app.convert_minor(v_r.amount_minor, v_r.currency, v_r.base_currency, v_fx.rate);
  if v_base is null or v_base <= 0 then raise exception 'The amount is too small to convert' using errcode = 'P0001'; end if;
  v_r.fx_rate := v_fx.rate; v_r.base_amount_minor := v_base;

  perform app.lock_request_budgets(v_r);
  v_flags := app.evaluate_request_budgets(v_r);
  select jsonb_agg(f) into v_block from jsonb_array_elements(v_flags) f where f ->> 'severity' = 'block';
  if v_block is not null then
    raise exception '%', (select string_agg(f ->> 'message', ' ') from jsonb_array_elements(v_block) f) using errcode = 'P0001';
  end if;

  v_round := v_r.current_round + 1;
  perform app.audit_context('spend_request.submitted');
  update public.spend_requests set status = 'submitted', fx_rate = v_fx.rate, fx_rate_date = v_fx.rate_date,
         fx_source = v_fx.source, base_amount_minor = v_base, flags = v_flags, submitted_at = now(), decided_at = null,
         current_round = v_round
   where id = v_r.id returning * into v_r;
  perform app.request_event(v_r, 'submitted', jsonb_build_object('round', v_round, 'amount_minor', v_r.amount_minor,
    'currency', v_r.currency, 'base_amount_minor', v_base));
  v_steps := app.start_request_approval(v_r, v_round);
  return jsonb_build_object('reference', v_r.reference, 'round', v_round, 'steps', v_steps, 'flags', v_r.flags);
end $$;

-- Withdraw: a draft or request awaiting a decision, or an approved request nothing has been claimed against.
create or replace function public.withdraw_spend_request(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests; v_c public.spend_commitments; v_out bigint;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  v_r := app.lock_request(p_id);
  if v_r.requester_id <> auth.uid() then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  if v_r.status not in ('draft', 'submitted', 'pending_approval', 'changes_requested', 'approved') then
    raise exception 'This spending request can no longer be withdrawn' using errcode = 'P0001';
  end if;
  if v_r.status = 'approved' and app.request_consumed(v_r) > 0 then
    raise exception 'Expenses have already been claimed against this approval. End the approval instead.' using errcode = 'P0001';
  end if;
  perform app.audit_context('spend_request.withdrawn', p_reason);
  update public.spend_request_steps set status = 'cancelled', completed_at = now()
   where request_id = v_r.id and round = v_r.current_round and status in ('waiting', 'open');
  select * into v_c from public.spend_commitments where request_id = v_r.id for update;
  if v_c.id is not null and v_c.status = 'open' then
    v_out := app.commitment_outstanding(v_c);
    update public.spend_commitments set status = 'released', released_at = now(), released_minor = v_out,
           release_reason = 'Withdrawn by the requester' where id = v_c.id;
  end if;
  update public.spend_requests set status = 'withdrawn', withdrawn_at = now(),
         ended_reason = nullif(left(trim(coalesce(p_reason, '')), 1000), '')
   where id = v_r.id returning * into v_r;
  perform app.request_event(v_r, 'withdrawn', jsonb_build_object('reason', nullif(trim(coalesce(p_reason, '')), ''),
    'released_minor', v_out));
end $$;

-- End an approval early (requester for their own; Finance for any). Releases the remaining commitment.
create or replace function app.end_request(p_r public.spend_requests, p_reason text, p_by_system boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_c public.spend_commitments; v_out bigint := 0;
begin
  select * into v_c from public.spend_commitments where request_id = p_r.id for update;
  if v_c.id is not null and v_c.status = 'open' then
    v_out := app.commitment_outstanding(v_c);
    update public.spend_commitments set status = 'released', released_at = now(), released_minor = v_out,
           release_reason = left(p_reason, 1000) where id = v_c.id;
  end if;
  update public.spend_requests set status = 'expired', expired_at = now(), ended_reason = left(p_reason, 1000)
   where id = p_r.id returning * into p_r;
  perform app.request_event(p_r, case when p_by_system then 'expired' else 'ended_early' end,
    jsonb_build_object('reason', p_reason, 'released_minor', v_out));
  if p_by_system or p_r.requester_id is distinct from auth.uid() then
    perform app.notify(p_r.organisation_id, p_r.requester_id, 'spend_request.expired', p_r.reference || ' approval has ended',
      p_reason || case when v_out > 0 then ' The unused ' || app.format_minor(v_out, p_r.base_currency) || ' is no longer reserved.' else '' end,
      '/spending-requests/' || p_r.id, null);
  end if;
end $$;

create or replace function public.end_spend_request(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  if not app.can_view_request(p_id) then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  v_r := app.lock_request(p_id);
  if v_r.requester_id <> auth.uid() and not app.has_permission('spend_requests.manage') then
    raise exception 'Only the requester or Finance can end this approval' using errcode = '42501';
  end if;
  if v_r.status not in ('approved', 'partially_used', 'fully_used') then
    raise exception 'Only approved requests can be ended' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Please give a reason' using errcode = 'P0001'; end if;
  perform app.audit_context('spend_request.ended', p_reason);
  perform app.end_request(v_r, trim(p_reason), false);
end $$;

-- -----------------------------------------------------------------------------
-- Decisions
-- -----------------------------------------------------------------------------
create or replace function public.decide_spend_request(p_id uuid, p_decision public.approval_decision, p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests; v_step public.spend_request_steps; v_behalf uuid := null;
        v_count integer; v_next uuid; v_status public.spend_request_status; v_flags jsonb; v_block jsonb;
        v_validity smallint; v_today date;
begin
  v_me := app.require_permission('expenses.approve');
  perform app.require_writable(v_me.organisation_id);
  if not app.can_view_request(p_id) then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  -- With the module switched off, requests are read-only (withdrawing and ending stay possible).
  perform app.require_feature(v_me.organisation_id, 'spend_requests');
  v_r := app.lock_request(p_id);
  if v_r.status not in ('submitted', 'pending_approval') then
    raise exception 'This spending request is not awaiting approval' using errcode = 'P0001';
  end if;
  if v_r.requester_id = auth.uid() then raise exception 'You cannot approve your own spending request' using errcode = '42501'; end if;
  select * into v_step from public.spend_request_steps
   where request_id = v_r.id and round = v_r.current_round and status = 'open' order by step_order limit 1 for update;
  if v_step.id is null then raise exception 'There is no open approval step' using errcode = 'P0001'; end if;
  if not (auth.uid() = any (v_step.eligible_user_ids)) then
    -- A delegate may cover several approvers: act for one who has not decided on this step yet.
    select d.delegator_user_id into v_behalf from public.approval_delegations d
     where d.organisation_id = v_r.organisation_id and d.delegate_user_id = auth.uid()
       and d.delegator_user_id = any (v_step.eligible_user_ids) and d.delegator_user_id <> v_r.requester_id
       and d.revoked_at is null and now() >= d.starts_at and now() < d.ends_at
       and not exists (select 1 from public.spend_request_decisions x where x.step_id = v_step.id
                        and coalesce(x.on_behalf_of, x.decided_by) = d.delegator_user_id)
     order by d.created_at limit 1;
    if v_behalf is null or not app.feature_enabled(v_r.organisation_id, 'advanced_approvals') then
      raise exception 'You are not an approver for this step' using errcode = '42501';
    end if;
  end if;
  if p_decision <> 'approved' and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'Please give a reason' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.spend_request_decisions d where d.step_id = v_step.id
              and (coalesce(d.on_behalf_of, d.decided_by) = coalesce(v_behalf, auth.uid())
                   or d.decided_by = auth.uid() or d.on_behalf_of = auth.uid())) then
    raise exception 'This approver has already decided on this step' using errcode = 'P0001';
  end if;

  perform app.audit_context('spend_request.' || p_decision::text, p_comment);
  insert into public.spend_request_decisions (organisation_id, request_id, step_id, round, decided_by, on_behalf_of, decision, comment)
  values (v_r.organisation_id, v_r.id, v_step.id, v_r.current_round, auth.uid(), v_behalf, p_decision,
          nullif(left(trim(coalesce(p_comment, '')), 2000), ''));

  if p_decision = 'approved' then
    select count(distinct coalesce(on_behalf_of, decided_by)) into v_count from public.spend_request_decisions
     where step_id = v_step.id and decision = 'approved';
    if v_count < v_step.required_approvals then
      update public.spend_requests set status = 'pending_approval' where id = v_r.id returning * into v_r;
      perform app.request_event(v_r, 'approval_recorded', jsonb_build_object('step', v_step.name, 'approvals', v_count,
        'required', v_step.required_approvals));
      return jsonb_build_object('status', 'pending_approval', 'step', v_step.name, 'approvals', v_count,
                                'required', v_step.required_approvals);
    end if;
    update public.spend_request_steps set status = 'approved', completed_at = now() where id = v_step.id;
    select id into v_next from public.spend_request_steps
     where request_id = v_r.id and round = v_r.current_round and status = 'waiting' order by step_order limit 1;
    if v_next is not null then
      update public.spend_requests set status = 'pending_approval' where id = v_r.id returning * into v_r;
      perform app.request_event(v_r, 'step_approved', jsonb_build_object('step', v_step.name));
      perform app.open_request_step(v_next);
      return jsonb_build_object('status', 'pending_approval', 'next_step', (select name from public.spend_request_steps where id = v_next));
    end if;

    -- Final approval: re-check budgets (they may have filled up since submission), then commit.
    perform app.lock_request_budgets(v_r);
    v_flags := app.evaluate_request_budgets(v_r);
    select jsonb_agg(f) into v_block from jsonb_array_elements(v_flags) f where f ->> 'severity' = 'block';
    if v_block is not null then
      raise exception 'Approving would exceed a budget that blocks overspending: %',
        (select string_agg(f ->> 'message', ' ') from jsonb_array_elements(v_block) f) using errcode = 'P0001';
    end if;
    select spend_request_validity_days into v_validity from public.organisation_settings where organisation_id = v_r.organisation_id;
    v_today := app.org_today(v_r.organisation_id);
    v_status := 'approved';
    update public.spend_requests set status = 'approved', approved_amount_minor = amount_minor,
           approved_base_minor = base_amount_minor, valid_until = greatest(expected_date, v_today) + v_validity,
           approved_at = now(), decided_at = now(),
           flags = (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(flags) f where f ->> 'source' <> 'budget') || v_flags
     where id = v_r.id returning * into v_r;
    -- Idempotent: one commitment per request.
    insert into public.spend_commitments (organisation_id, request_id, currency, amount_minor)
    values (v_r.organisation_id, v_r.id, v_r.base_currency, v_r.approved_base_minor)
    on conflict (request_id) do nothing;
    perform app.request_event(v_r, 'approved', jsonb_build_object('approved_amount_minor', v_r.approved_amount_minor,
      'currency', v_r.currency, 'committed_base_minor', v_r.approved_base_minor, 'valid_until', v_r.valid_until));
    perform app.fire_request_budget_alerts(v_r);
    perform app.notify(v_r.organisation_id, v_r.requester_id, 'spend_request.approved', v_r.reference || ' approved',
      'You can spend up to ' || app.format_minor(v_r.approved_amount_minor, v_r.currency) || ' on "' || left(v_r.title, 100)
        || '" until ' || to_char(v_r.valid_until, 'DD/MM/YYYY') || '. Claim it with "Create expense from request".',
      '/spending-requests/' || v_r.id, null);
  else
    update public.spend_request_steps set status = p_decision::text::public.approval_step_status, completed_at = now() where id = v_step.id;
    update public.spend_request_steps set status = 'cancelled', completed_at = now()
     where request_id = v_r.id and round = v_r.current_round and status = 'waiting';
    v_status := case when p_decision = 'rejected' then 'rejected' else 'changes_requested' end;
    update public.spend_requests set status = v_status, decided_at = now(),
           rejected_at = case when v_status = 'rejected' then now() else rejected_at end
     where id = v_r.id returning * into v_r;
    perform app.request_event(v_r, v_status::text, jsonb_build_object('step', v_step.name));
    perform app.notify(v_r.organisation_id, v_r.requester_id,
      case when v_status = 'rejected' then 'spend_request.rejected' else 'spend_request.changes_requested' end,
      v_r.reference || case when v_status = 'rejected' then ' was not approved' else ' needs changes' end,
      trim(p_comment), '/spending-requests/' || v_r.id, null);
  end if;
  return jsonb_build_object('status', v_status);
end $$;

create or replace function public.add_spend_request_comment(p_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests; v_id uuid; v_body text := trim(coalesce(p_body, '')); v_user uuid;
        v_name text;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  if not app.can_view_request(p_id) then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  perform app.require_feature(v_me.organisation_id, 'spend_requests');
  select * into v_r from public.spend_requests where id = p_id;
  if v_r.status = 'draft' and v_r.current_round = 0 then
    raise exception 'Comments can be added once the request has been submitted' using errcode = 'P0001';
  end if;
  if length(v_body) not between 1 and 2000 then
    raise exception 'Comments must be between 1 and 2,000 characters' using errcode = 'P0001';
  end if;
  perform app.audit_context('spend_request.comment_added');
  insert into public.spend_request_comments (organisation_id, request_id, author_id, body)
  values (v_r.organisation_id, v_r.id, auth.uid(), v_body) returning id into v_id;
  select full_name into v_name from public.profiles where id = auth.uid();
  for v_user in
    select distinct u from (
      select v_r.requester_id as u
      union select unnest(s.eligible_user_ids) from public.spend_request_steps s where s.request_id = v_r.id and s.round = v_r.current_round
      union select d.decided_by from public.spend_request_decisions d where d.request_id = v_r.id) x
     where u is not null and u <> auth.uid()
  loop
    perform app.notify(v_r.organisation_id, v_user, 'spend_request.comment', 'New comment on ' || v_r.reference,
      coalesce(nullif(v_name, ''), 'A colleague') || ': ' || left(v_body, 300), '/spending-requests/' || v_r.id, null);
  end loop;
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- Expenses drawing on a request
-- -----------------------------------------------------------------------------
-- Validates the link, serialises concurrent claims on the request (row lock) and adds
-- review flags. Over the limit (approved × (1 + tolerance)) the company policy decides
-- whether submission is blocked or the approver is warned. Approval is never skipped.
create or replace function app.expenses_spend_request_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.spend_requests; v_set public.organisation_settings; v_used bigint; v_this bigint; v_limit bigint;
        v_flags jsonb := '[]'::jsonb; v_submitting boolean := new.status = 'submitted' and old.status <> 'submitted';
        v_kept jsonb;
begin
  if new.spend_request_id is distinct from old.spend_request_id and old.status not in ('draft', 'changes_requested') then
    raise exception 'The spending request link can only change while the expense is being edited' using errcode = 'P0001';
  end if;
  v_kept := (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(new.flags) f where f ->> 'source' <> 'spend_request');
  if new.spend_request_id is null then
    new.flags := v_kept;
    return new;
  end if;
  if not (new.status in ('draft', 'changes_requested') or v_submitting) then return new; end if;
  if v_submitting and not app.feature_enabled(new.organisation_id, 'spend_requests') then
    raise exception 'Pre-spend requests are switched off for your company. Remove the link to submit this expense for normal approval.'
      using errcode = 'P0001';
  end if;

  select * into r from public.spend_requests where id = new.spend_request_id for update;
  if r.id is null or r.organisation_id <> new.organisation_id or r.requester_id <> new.employee_id then
    raise exception 'Spending request not found' using errcode = 'P0002';
  end if;
  if r.status not in ('approved', 'partially_used', 'fully_used') then
    if v_submitting then
      raise exception 'Spending request % is no longer open for claims. Remove the link to submit this expense for normal approval.',
        r.reference using errcode = 'P0001';
    end if;
    new.flags := v_kept || app.flag('spend_request', 'request_closed', 'block',
      format('Spending request %s is no longer open for claims. Remove the link to submit this expense for normal approval.', r.reference),
      jsonb_build_object('request_id', r.id));
    return new;
  end if;
  select * into v_set from public.organisation_settings where organisation_id = new.organisation_id;
  v_used := app.request_consumed(r, new.id);
  v_this := app.expense_request_amount(new, r);
  v_limit := r.approved_amount_minor + round(r.approved_amount_minor * v_set.spend_request_tolerance_pct / 100.0)::bigint;
  v_flags := v_flags || app.flag('spend_request', 'pre_approved', 'info',
    format('Pre-approved under %s "%s": %s approved, %s already claimed.', r.reference, left(r.title, 80),
           app.format_minor(r.approved_amount_minor, r.currency), app.format_minor(v_used, r.currency)),
    jsonb_build_object('request_id', r.id, 'reference', r.reference, 'approved_minor', r.approved_amount_minor,
                       'used_minor', v_used, 'currency', r.currency));
  if v_this is not null and v_used + v_this > v_limit then
    if v_set.spend_request_overspend_action = 'block' and v_submitting then
      raise exception 'This expense takes % over the amount approved in % (limit %). Reduce the amount or remove the link and submit it for normal approval.',
        app.format_minor(v_used + v_this - r.approved_amount_minor, r.currency), r.reference, app.format_minor(v_limit, r.currency)
        using errcode = 'P0001';
    end if;
    v_flags := v_flags || app.flag('spend_request', 'over_pre_approval',
      case v_set.spend_request_overspend_action when 'block' then 'block' else 'warn' end,
      format('Goes %s over the amount pre-approved in %s.', app.format_minor(v_used + v_this - r.approved_amount_minor, r.currency), r.reference),
      jsonb_build_object('request_id', r.id, 'over_minor', v_used + v_this - r.approved_amount_minor));
  end if;
  if new.expense_date is not null and r.valid_until is not null and new.expense_date > r.valid_until then
    v_flags := v_flags || app.flag('spend_request', 'after_approval_period', 'warn',
      format('Dated after the approval period of %s ended (%s).', r.reference, to_char(r.valid_until, 'DD/MM/YYYY')));
  end if;
  if new.category_id is distinct from r.category_id or new.department_id is distinct from r.department_id
     or new.cost_centre_id is distinct from r.cost_centre_id or new.project_id is distinct from r.project_id then
    v_flags := v_flags || app.flag('spend_request', 'coding_differs_from_request', 'warn',
      format('Coded differently from the approved request %s (category, department, cost centre or project).', r.reference));
  end if;
  new.flags := v_kept || v_flags;
  return new;
end $$;
create trigger trg_expenses_spend_request_guard before update on public.expenses
  for each row execute function app.expenses_spend_request_guard();

-- Approved -> partially used -> fully used (and back if a claim is rejected or withdrawn).
create or replace function app.refresh_request_usage(p_request uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.spend_requests; v_used bigint; v_status public.spend_request_status;
begin
  select * into r from public.spend_requests where id = p_request for update;
  if r.id is null or r.status not in ('approved', 'partially_used', 'fully_used') then return; end if;
  v_used := app.request_consumed(r);
  v_status := case when v_used <= 0 then 'approved' when v_used >= r.approved_amount_minor then 'fully_used'
                   else 'partially_used' end;
  if v_status <> r.status then
    update public.spend_requests set status = v_status where id = r.id returning * into r;
    perform app.request_event(r, 'usage_changed', jsonb_build_object('status', v_status, 'used_minor', v_used));
  end if;
end $$;

create or replace function app.expenses_request_usage_after() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status or new.spend_request_id is distinct from old.spend_request_id then
    if old.spend_request_id is not null then perform app.refresh_request_usage(old.spend_request_id); end if;
    if new.spend_request_id is not null and new.spend_request_id is distinct from old.spend_request_id then
      perform app.refresh_request_usage(new.spend_request_id);
    end if;
  end if;
  return null;
end $$;
create trigger trg_expenses_request_usage after update on public.expenses
  for each row when (new.spend_request_id is not null or old.spend_request_id is not null)
  execute function app.expenses_request_usage_after();

-- Start an expense from an approved request (pre-filled; normal editor, receipt rules and approval).
create or replace function public.create_expense_from_request(p_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_r public.spend_requests; v_remaining bigint; v_limit bigint; v_tol smallint;
        v_today date; v_id uuid;
begin
  v_me := app.require_permission('spend_requests.create_own');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'spend_requests');
  v_r := app.lock_request(p_id);
  if v_r.requester_id <> auth.uid() then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
  if v_r.status not in ('approved', 'partially_used') then
    raise exception 'Only approved requests with money left can be claimed' using errcode = 'P0001';
  end if;
  select spend_request_tolerance_pct into v_tol from public.organisation_settings where organisation_id = v_r.organisation_id;
  v_remaining := v_r.approved_amount_minor - app.request_consumed(v_r);
  v_limit := v_remaining + round(v_r.approved_amount_minor * v_tol / 100.0)::bigint;
  if v_limit <= 0 then raise exception 'Nothing is left to claim on this request' using errcode = 'P0001'; end if;
  v_today := app.org_today(v_r.organisation_id);
  v_id := public.save_expense_draft(null, jsonb_build_object(
    'expense_type', 'standard', 'description', v_r.title, 'category_id', v_r.category_id, 'merchant_name', v_r.merchant_name,
    'expense_date', least(v_r.expected_date, v_today), 'currency', v_r.currency,
    'amount_minor', case when v_remaining > 0 then v_remaining end, 'department_id', v_r.department_id,
    'cost_centre_id', v_r.cost_centre_id, 'project_id', v_r.project_id));
  perform app.audit_context('expense.linked_to_request');
  update public.expenses set spend_request_id = v_r.id where id = v_id;
  perform app.request_event(v_r, 'expense_started', jsonb_build_object('expense_id', v_id,
    'reference', (select reference from public.expenses where id = v_id)));
  return v_id;
end $$;

-- Link or unlink (p_request_id null) one of your own draft expenses.
create or replace function public.link_expense_to_request(p_expense_id uuid, p_request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_e public.expenses; v_r public.spend_requests;
begin
  v_me := app.require_permission('expenses.create_own');
  perform app.require_writable(v_me.organisation_id);
  v_e := app.lock_expense(p_expense_id);
  if v_e.employee_id <> auth.uid() then raise exception 'You can only change your own expenses' using errcode = '42501'; end if;
  if p_request_id is not null then
    perform app.require_feature(v_me.organisation_id, 'spend_requests');
    select * into v_r from public.spend_requests where id = p_request_id and organisation_id = v_me.organisation_id;
    if v_r.id is null or v_r.requester_id <> auth.uid() then raise exception 'Spending request not found' using errcode = 'P0002'; end if;
    if v_r.status not in ('approved', 'partially_used', 'fully_used') then
      raise exception 'Only approved requests can be claimed' using errcode = 'P0001';
    end if;
  end if;
  perform app.audit_context(case when p_request_id is null then 'expense.unlinked_from_request' else 'expense.linked_to_request' end);
  update public.expenses set spend_request_id = p_request_id where id = v_e.id;
end $$;

-- -----------------------------------------------------------------------------
-- Daily job (service role): expiry reminders and expiry
-- -----------------------------------------------------------------------------
create or replace function public.process_spend_requests() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.spend_requests; v_expired integer := 0; v_reminded integer := 0; v_today date; v_out bigint;
begin
  for r in select x.* from public.spend_requests x
            where x.status in ('approved', 'partially_used') and x.expiry_reminder_sent_at is null
              and app.org_access_state(x.organisation_id) = 'full'
              and x.valid_until - 7 <= app.org_today(x.organisation_id) and x.valid_until >= app.org_today(x.organisation_id)
            for update skip locked loop
    v_out := coalesce((select app.commitment_outstanding(c) from public.spend_commitments c where c.request_id = r.id), 0);
    update public.spend_requests set expiry_reminder_sent_at = now() where id = r.id;
    if v_out > 0 then
      perform app.notify(r.organisation_id, r.requester_id, 'spend_request.expiring', r.reference || ' approval ends soon',
        'Your approval for "' || left(r.title, 100) || '" ends on ' || to_char(r.valid_until, 'DD/MM/YYYY')
          || '. Claim any spending before then.', '/spending-requests/' || r.id, null);
      v_reminded := v_reminded + 1;
    end if;
  end loop;
  for r in select x.* from public.spend_requests x
            where x.status in ('approved', 'partially_used', 'fully_used')
              and x.valid_until < app.org_today(x.organisation_id)
              and app.org_access_state(x.organisation_id) = 'full'
            for update skip locked loop
    v_today := app.org_today(r.organisation_id);
    perform set_config('sanqo.audit_event', 'spend_request.expired', true);
    perform app.end_request(r, 'The approval period ended on ' || to_char(r.valid_until, 'DD/MM/YYYY') || '.', true);
    v_expired := v_expired + 1;
  end loop;
  return jsonb_build_object('reminded', v_reminded, 'expired', v_expired);
end $$;

-- -----------------------------------------------------------------------------
-- Company rules
-- -----------------------------------------------------------------------------
create or replace function public.update_spend_request_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  if not (app.has_permission('org.manage_settings') or app.has_permission('spend_requests.manage')) then
    raise exception 'Permission denied (spending request rules). Administrator roles require two-step verification.' using errcode = '42501';
  end if;
  perform app.require_writable(v_me.organisation_id);
  perform app.audit_context('organisation.spend_request_rules_updated');
  update public.organisation_settings set
    spend_request_validity_days = coalesce((p ->> 'validity_days')::smallint, spend_request_validity_days),
    spend_request_tolerance_pct = coalesce((p ->> 'tolerance_pct')::smallint, spend_request_tolerance_pct),
    spend_request_overspend_action = coalesce(nullif(p ->> 'overspend_action', ''), spend_request_overspend_action),
    spend_request_finance_from_minor = case when p ? 'finance_from_minor' then nullif(p ->> 'finance_from_minor', '')::bigint
                                            else spend_request_finance_from_minor end,
    updated_by = auth.uid()
   where organisation_id = v_me.organisation_id;
exception
  when check_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Please check the values: validity 1–365 days, tolerance 0–50%%, and a positive amount' using errcode = 'P0001';
end $$;

-- Workflows: add applies_to (expenses or spending requests). Request workflows are never the default.
create or replace function public.upsert_workflow(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_id uuid; v_step jsonb; v_i integer := 0; v_steps integer;
        v_applies text := coalesce(nullif(p ->> 'applies_to', ''), 'expense');
        v_default boolean := coalesce((p ->> 'is_default')::boolean, false);
begin
  v_me := app.require_permission('workflows.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  if v_applies not in ('expense', 'spend_request') then raise exception 'Unknown workflow type' using errcode = 'P0001'; end if;
  if p_id is not null and exists (select 1 from public.approval_workflows where id = p_id and organisation_id = v_org
                                   and applies_to <> v_applies) then
    raise exception 'A workflow cannot change between expenses and spending requests' using errcode = 'P0001';
  end if;
  v_steps := coalesce(jsonb_array_length(p -> 'steps'), 0);
  if v_steps = 0 or v_steps > 10 then raise exception 'A workflow needs between 1 and 10 steps' using errcode = 'P0001'; end if;
  if v_applies = 'spend_request' then
    perform app.require_feature(v_org, 'spend_requests');
    if not app.feature_enabled(v_org, 'advanced_approvals') then
      raise exception 'Spending request workflows need the Multi-step approvals feature' using errcode = 'P0001';
    end if;
    v_default := false;
  elsif not app.feature_enabled(v_org, 'advanced_approvals') and (not v_default or v_steps > 1) then
    raise exception 'Multi-step and conditional workflows need the Multi-step approvals feature' using errcode = 'P0001';
  end if;
  for v_step in select * from jsonb_array_elements(p -> 'steps') loop
    if v_step ->> 'approver_type' = 'role' and not exists (select 1 from public.roles where code = v_step ->> 'role_code'
         and (organisation_id is null or organisation_id = v_org)) then
      raise exception 'Unknown role in step %', v_i + 1 using errcode = 'P0001';
    end if;
    v_i := v_i + 1;
  end loop;
  perform app.audit_context(case when p_id is null then 'workflow.created' else 'workflow.updated' end);
  if v_default then
    update public.approval_workflows set is_default = false
     where organisation_id = v_org and is_default and applies_to = 'expense' and id is distinct from p_id;
  end if;
  if p_id is null then
    insert into public.approval_workflows (organisation_id, name, description, priority, is_default, is_active,
      min_amount_minor, max_amount_minor, category_ids, department_ids, expense_type, applies_to)
    values (v_org, trim(p ->> 'name'), nullif(trim(p ->> 'description'), ''), coalesce((p ->> 'priority')::integer, 100),
            v_default, coalesce((p ->> 'is_active')::boolean, true), nullif(p ->> 'min_amount_minor', '')::bigint,
            nullif(p ->> 'max_amount_minor', '')::bigint,
            coalesce(array(select jsonb_array_elements_text(p -> 'category_ids'))::uuid[], '{}'),
            coalesce(array(select jsonb_array_elements_text(p -> 'department_ids'))::uuid[], '{}'),
            case when v_applies = 'expense' then nullif(p ->> 'expense_type', '')::public.expense_type end, v_applies)
    returning id into v_id;
  else
    update public.approval_workflows set name = trim(p ->> 'name'), description = nullif(trim(p ->> 'description'), ''),
           priority = coalesce((p ->> 'priority')::integer, priority), is_default = v_default,
           is_active = coalesce((p ->> 'is_active')::boolean, is_active),
           min_amount_minor = nullif(p ->> 'min_amount_minor', '')::bigint, max_amount_minor = nullif(p ->> 'max_amount_minor', '')::bigint,
           category_ids = coalesce(array(select jsonb_array_elements_text(p -> 'category_ids'))::uuid[], '{}'),
           department_ids = coalesce(array(select jsonb_array_elements_text(p -> 'department_ids'))::uuid[], '{}'),
           expense_type = case when v_applies = 'expense' then nullif(p ->> 'expense_type', '')::public.expense_type end
     where id = p_id and organisation_id = v_org returning id into v_id;
    if v_id is null then raise exception 'Workflow not found' using errcode = 'P0002'; end if;
    delete from public.approval_workflow_steps where workflow_id = v_id;
  end if;
  v_i := 0;
  for v_step in select * from jsonb_array_elements(p -> 'steps') loop
    v_i := v_i + 1;
    insert into public.approval_workflow_steps (organisation_id, workflow_id, step_order, name, approver_type, role_code,
                                                approver_user_id, required_approvals)
    values (v_org, v_id, v_i, coalesce(nullif(trim(v_step ->> 'name'), ''), 'Step ' || v_i),
            (v_step ->> 'approver_type')::public.approver_type,
            case when v_step ->> 'approver_type' = 'role' then v_step ->> 'role_code' end,
            case when v_step ->> 'approver_type' = 'user' then nullif(v_step ->> 'approver_user_id', '')::uuid end,
            coalesce((v_step ->> 'required_approvals')::smallint, 1));
  end loop;
  if not exists (select 1 from public.approval_workflows where organisation_id = v_org and is_default and is_active
                  and applies_to = 'expense') then
    raise exception 'Keep one active default workflow' using errcode = 'P0001';
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then
    raise exception 'Please check the workflow: each step needs an approver (role or person) and amounts must be valid'
      using errcode = 'P0001';
end $$;

-- -----------------------------------------------------------------------------
-- Views (security invoker: RLS decides which rows the caller sees)
-- -----------------------------------------------------------------------------
create view public.spend_request_register with (security_invoker = true) as
select r.id, r.organisation_id, r.reference, r.status, r.priority, r.requester_id, p.full_name as requester_name,
       p.email as requester_email, r.title, r.justification, r.notes, r.currency, r.amount_minor, r.base_currency, r.fx_rate,
       r.fx_rate_date, r.fx_source, r.base_amount_minor, r.approved_amount_minor, r.approved_base_minor, r.valid_until,
       r.category_id, c.name as category_name, r.department_id, d.name as department_name, r.cost_centre_id,
       cc.code as cost_centre_code, cc.name as cost_centre_name, r.project_id, pr.code as project_code, pr.name as project_name,
       r.merchant_name, r.expected_date, r.flags, r.current_round, r.submitted_at, r.decided_at, r.approved_at, r.rejected_at,
       r.withdrawn_at, r.expired_at, r.ended_reason, r.created_at, r.updated_at,
       u.consumed_minor, u.remaining_minor, u.outstanding_base_minor, u.linked_count, u.limit_minor, u.commitment_status,
       (select s.name from public.spend_request_steps s where s.request_id = r.id and s.round = r.current_round and s.status = 'open'
         order by s.step_order limit 1) as current_step_name
  from public.spend_requests r
  left join public.profiles p on p.id = r.requester_id
  left join public.expense_categories c on c.id = r.category_id
  left join public.departments d on d.id = r.department_id
  left join public.cost_centres cc on cc.id = r.cost_centre_id
  left join public.projects pr on pr.id = r.project_id
  cross join lateral app.request_usage(r.id) u;

create view public.my_spend_request_queue with (security_invoker = true) as
select r.*, s.id as step_id, s.name as step_name, s.step_order, s.opened_at, s.required_approvals, s.escalated,
       not ((select auth.uid()) = any (s.eligible_user_ids)) as via_delegation
  from public.spend_request_steps s
  join public.spend_request_register r on r.id = s.request_id and r.current_round = s.round
 where s.status = 'open' and r.status in ('submitted', 'pending_approval')
   and r.requester_id <> (select auth.uid())
   and ((select auth.uid()) = any (s.eligible_user_ids) or s.eligible_user_ids && array(select app.my_delegators()))
   and not exists (select 1 from public.spend_request_decisions d where d.step_id = s.id and d.decided_by = (select auth.uid()));

-- Finance overview (base currency).
create or replace function public.spend_request_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_today date;
begin
  v_me := app.require_permission('spend_requests.view_all');
  v_today := app.org_today(v_me.organisation_id);
  return (
    with r as (select x.*, app.commitment_outstanding(c) as outstanding
                 from public.spend_requests x left join public.spend_commitments c on c.request_id = x.id
                where x.organisation_id = v_me.organisation_id)
    select jsonb_build_object(
      'currency', (select base_currency from public.organisation_settings where organisation_id = v_me.organisation_id),
      'awaiting_count', (select count(*) from r where status in ('submitted', 'pending_approval')),
      'awaiting_base_minor', (select coalesce(sum(base_amount_minor), 0) from r where status in ('submitted', 'pending_approval')),
      'open_count', (select count(*) from r where status in ('approved', 'partially_used')),
      'outstanding_base_minor', (select coalesce(sum(outstanding), 0) from r),
      'approved_fy_base_minor', (select coalesce(sum(approved_base_minor), 0) from r
                                  where approved_at >= app.fy_start(v_me.organisation_id, v_today)),
      'expiring_14_count', (select count(*) from r where status in ('approved', 'partially_used')
                              and valid_until between v_today and v_today + 14 and outstanding > 0),
      'by_category', coalesce((select jsonb_agg(x order by x.outstanding_minor desc) from (
          select coalesce(c.name, 'Uncategorised') as label, count(*) as count, sum(r.outstanding) as outstanding_minor
            from r left join public.expense_categories c on c.id = r.category_id
           where r.outstanding > 0 group by 1) x), '[]'::jsonb)));
end $$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.spend_requests enable row level security;
alter table public.spend_request_steps enable row level security;
alter table public.spend_request_decisions enable row level security;
alter table public.spend_request_comments enable row level security;
alter table public.spend_request_events enable row level security;
alter table public.spend_commitments enable row level security;

create policy spend_requests_read on public.spend_requests for select to authenticated
  using (organisation_id = (select app.current_org()) and (
           requester_id = (select auth.uid())
        or (select app.has_permission('spend_requests.view_all'))
        or ((select app.has_permission('expenses.view_team')) and requester_id in (select app.my_reports()))
        or id in (select app.requests_i_approve())
        or id in (select app.requests_linked_to_my_approvals())));
create policy spend_request_steps_read on public.spend_request_steps for select to authenticated
  using (exists (select 1 from public.spend_requests r where r.id = request_id));
create policy spend_request_decisions_read on public.spend_request_decisions for select to authenticated
  using (exists (select 1 from public.spend_requests r where r.id = request_id));
create policy spend_request_comments_read on public.spend_request_comments for select to authenticated
  using (exists (select 1 from public.spend_requests r where r.id = request_id));
create policy spend_request_events_read on public.spend_request_events for select to authenticated
  using (exists (select 1 from public.spend_requests r where r.id = request_id));
create policy spend_commitments_read on public.spend_commitments for select to authenticated
  using (exists (select 1 from public.spend_requests r where r.id = request_id));

-- -----------------------------------------------------------------------------
-- Grants (re-applied pattern from 0008)
-- -----------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;
revoke select on public.platform_admins, public.platform_audit_events, public.stripe_events,
  public.notification_deliveries from authenticated;
revoke select on public.merchants from authenticated;
grant select (id, organisation_id, name, normalised_name, tax_number, created_at) on public.merchants to authenticated;
grant all on all tables in schema public to service_role;

revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.current_org(), app.has_permission(text), app.is_platform_admin(), app.my_reports(),
  app.my_delegators(), app.expenses_i_approve(), app.budget_spend(public.budgets), app.jwt_aal(),
  app.requests_i_approve(), app.requests_linked_to_my_approvals(), app.request_usage(uuid) to authenticated;
grant execute on function public.save_spend_request(uuid, jsonb), public.submit_spend_request(uuid),
  public.withdraw_spend_request(uuid, text), public.end_spend_request(uuid, text),
  public.decide_spend_request(uuid, public.approval_decision, text), public.add_spend_request_comment(uuid, text),
  public.create_expense_from_request(uuid), public.link_expense_to_request(uuid, uuid),
  public.update_spend_request_settings(jsonb), public.spend_request_overview(), public.budget_status(),
  public.budget_commitments(uuid), public.upsert_workflow(uuid, jsonb) to authenticated;
grant execute on function public.get_invitation(text) to anon;
revoke execute on function public.process_spend_requests() from authenticated;
grant execute on function public.process_spend_requests() to service_role;
grant execute on all functions in schema app to service_role;
