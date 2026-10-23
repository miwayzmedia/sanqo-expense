-- =============================================================================
-- Sanqo Expense — 0012 Subscription & Renewal Manager (customer-facing)
-- Language: PostgreSQL (plpgsql/sql)
--
-- Companies track their OWN recurring supplier costs: software, contracts, memberships,
-- insurance. Deliberately separate from Sanqo's SaaS billing (public.subscriptions /
-- Stripe / plan entitlements): every object here is prefixed vendor_.
-- Expected payment dates are a schedule only — nothing here records a payment. Actual
-- payments are approved expenses linked to a subscription.
-- =============================================================================

insert into public.features (code, name, description, is_core, default_enabled, sort_order) values
  ('subscriptions', 'Subscriptions & renewals', 'Track recurring supplier costs, renewal dates, notice deadlines and price changes, with reminders.',
   false, true, 175);
insert into public.plan_features (plan_code, feature_code)
select p, 'subscriptions' from unnest(array['trial', 'growth', 'business']) p
 where exists (select 1 from public.plans where code = p);

insert into public.permissions (code, description, feature_code, is_privileged) values
  ('subscriptions.view', 'View the company''s subscriptions, contracts and renewals', 'subscriptions', true),
  ('subscriptions.manage', 'Add and change subscriptions, record price changes and cancellations', 'subscriptions', true);
insert into public.role_permissions (role_id, permission_code)
select r.id, x.code from public.roles r
  cross join lateral (values ('subscriptions.view'), ('subscriptions.manage')) x(code)
 where r.organisation_id is null and r.code in ('company_admin', 'finance_admin')
union all
select r.id, 'subscriptions.view' from public.roles r where r.organisation_id is null and r.code = 'auditor'
on conflict do nothing;

alter table public.organisation_settings
  add column subscription_reminder_days smallint[] not null default '{60,30,14,7,0}'
    check (cardinality(subscription_reminder_days) between 1 and 10
           and 0 <= all (subscription_reminder_days) and 365 >= all (subscription_reminder_days));

create type public.vendor_subscription_status as enum ('active', 'trial', 'pending_cancellation', 'cancelled', 'expired', 'paused');
create type public.billing_frequency as enum ('weekly', 'monthly', 'quarterly', 'semi_annual', 'annual', 'custom');
create type public.interval_unit as enum ('day', 'week', 'month', 'year');

create table public.vendor_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 160),
  supplier_name text not null check (length(trim(supplier_name)) between 1 and 200),
  supplier_normalised text generated always as
    (trim(lower(regexp_replace(supplier_name, '[^A-Za-z0-9]+', ' ', 'g')))) stored,
  description text check (description is null or length(description) <= 2000),
  category_id uuid,
  currency char(3) not null references public.currencies(code),
  amount_minor bigint not null check (amount_minor > 0),
  billing_frequency public.billing_frequency not null default 'monthly',
  interval_unit public.interval_unit not null default 'month',
  interval_count smallint not null default 1 check (interval_count between 1 and 60),
  start_date date not null,
  -- Payments fall on billing_anchor_date + k × interval (k ≥ 0), computed from the fixed anchor
  -- so month-end dates never drift (31 Jan → 28/29 Feb → 31 Mar).
  billing_anchor_date date not null,
  next_payment_date date,
  renewal_date date,
  renewal_term_months smallint check (renewal_term_months is null or renewal_term_months between 1 and 120),
  contract_end_date date,
  notice_period_days smallint not null default 0 check (notice_period_days between 0 and 730),
  auto_renew boolean not null default true,
  owner_user_id uuid,
  department_id uuid,
  cost_centre_id uuid,
  budget_id uuid,
  -- Non-sensitive description only, e.g. "Company Amex ending 1004" or "Direct debit".
  payment_method_note text check (payment_method_note is null or (length(payment_method_note) <= 120
    and payment_method_note !~ '[0-9]([ -]?[0-9]){11,}' and payment_method_note !~* '(cvv|cvc|security code|expiry)')),
  notes text check (notes is null or length(notes) <= 4000),
  status public.vendor_subscription_status not null default 'active',
  trial_ends_on date,
  cancellation_notice_date date,
  cancellation_effective_date date,
  supplier_cancellation_confirmed boolean not null default false,
  supplier_cancellation_reference text check (supplier_cancellation_reference is null or length(supplier_cancellation_reference) <= 120),
  status_changed_at timestamptz,
  reminder_days smallint[] check (reminder_days is null or (cardinality(reminder_days) between 1 and 10
    and 0 <= all (reminder_days) and 365 >= all (reminder_days))),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id),
  foreign key (owner_user_id, organisation_id) references public.memberships(user_id, organisation_id),
  foreign key (department_id, organisation_id) references public.departments(id, organisation_id),
  foreign key (cost_centre_id, organisation_id) references public.cost_centres(id, organisation_id),
  foreign key (budget_id, organisation_id) references public.budgets(id, organisation_id),
  check (billing_frequency = 'custom' or (billing_frequency, interval_unit, interval_count) in
    (('weekly'::public.billing_frequency, 'week'::public.interval_unit, 1::smallint),
     ('monthly', 'month', 1), ('quarterly', 'month', 3), ('semi_annual', 'month', 6), ('annual', 'year', 1))),
  check (contract_end_date is null or contract_end_date >= start_date),
  check (status not in ('pending_cancellation', 'cancelled') or cancellation_effective_date is not null)
);
create index vendor_subscriptions_org_idx on public.vendor_subscriptions (organisation_id, status);
create index vendor_subscriptions_supplier_idx on public.vendor_subscriptions (organisation_id, supplier_normalised);
create index vendor_subscriptions_owner_idx on public.vendor_subscriptions (owner_user_id);

create table public.vendor_subscription_price_changes (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  previous_amount_minor bigint not null,
  previous_currency char(3) not null,
  new_amount_minor bigint not null,
  new_currency char(3) not null,
  -- Null when the currency changed (amounts are not comparable without a rate).
  change_minor bigint,
  change_pct numeric(9, 2),
  effective_date date not null,
  reason text check (reason is null or length(reason) <= 500),
  changed_by uuid references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (subscription_id, organisation_id) references public.vendor_subscriptions(id, organisation_id)
);
create index vendor_price_changes_idx on public.vendor_subscription_price_changes (subscription_id, created_at desc);

create table public.vendor_subscription_events (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  event text not null check (event ~ '^[a-z_]{2,40}$'),
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (subscription_id, organisation_id) references public.vendor_subscriptions(id, organisation_id)
);
create index vendor_subscription_events_idx on public.vendor_subscription_events (subscription_id, created_at);

-- Idempotency ledger for scheduled reminders.
create table public.vendor_subscription_reminders (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_id uuid not null,
  kind text not null check (kind in ('renewal', 'notice_deadline', 'contract_end')),
  event_date date not null,
  offset_days smallint not null,
  status text not null check (status in ('sent', 'skipped')),
  created_at timestamptz not null default now(),
  unique (subscription_id, kind, event_date, offset_days),
  foreign key (subscription_id, organisation_id) references public.vendor_subscriptions(id, organisation_id)
);

create table public.vendor_subscription_duplicate_reviews (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  subscription_a uuid not null,
  subscription_b uuid not null,
  note text check (note is null or length(note) <= 500),
  reviewed_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (subscription_a, subscription_b),
  check (subscription_a < subscription_b),
  foreign key (subscription_a, organisation_id) references public.vendor_subscriptions(id, organisation_id),
  foreign key (subscription_b, organisation_id) references public.vendor_subscriptions(id, organisation_id)
);

alter table public.expenses add column vendor_subscription_id uuid,
  add constraint expenses_vendor_subscription_fk foreign key (vendor_subscription_id, organisation_id)
    references public.vendor_subscriptions(id, organisation_id);
create index expenses_vendor_subscription_idx on public.expenses (vendor_subscription_id) where vendor_subscription_id is not null;

-- -----------------------------------------------------------------------------
-- Triggers
-- -----------------------------------------------------------------------------
create trigger trg_vendor_subscriptions_updated before update on public.vendor_subscriptions
  for each row execute function app.set_updated_at();
do $$
declare t text;
begin
  foreach t in array array['vendor_subscription_price_changes', 'vendor_subscription_events'] loop
    execute format('create trigger trg_%1$s_immutable before update or delete on public.%1$I for each row execute function app.block_mutation()', t);
  end loop;
  foreach t in array array['vendor_subscriptions', 'vendor_subscription_price_changes', 'vendor_subscription_duplicate_reviews'] loop
    execute format('create trigger trg_audit_%1$s after insert or update or delete on public.%1$I for each row execute function app.audit_row()', t);
  end loop;
end $$;

create or replace function app.valid_vs_transition(p_from public.vendor_subscription_status, p_to public.vendor_subscription_status)
returns boolean language sql immutable as $$
  select p_from = p_to or (p_from, p_to) in (
    ('trial', 'active'), ('trial', 'pending_cancellation'), ('trial', 'cancelled'), ('trial', 'paused'), ('trial', 'expired'),
    ('active', 'pending_cancellation'), ('active', 'cancelled'), ('active', 'paused'), ('active', 'expired'),
    ('paused', 'active'), ('paused', 'pending_cancellation'), ('paused', 'cancelled'), ('paused', 'expired'),
    ('pending_cancellation', 'active'), ('pending_cancellation', 'cancelled'), ('pending_cancellation', 'expired'),
    ('cancelled', 'active'), ('expired', 'active')
  )
$$;

create or replace function app.vendor_subscriptions_before_update() returns trigger
language plpgsql as $$
begin
  if new.id <> old.id or new.organisation_id <> old.organisation_id or new.created_at <> old.created_at then
    raise exception 'Subscription identity fields are permanent' using errcode = 'P0001';
  end if;
  if not app.valid_vs_transition(old.status, new.status) then
    raise exception 'Invalid subscription status change % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  if new.status <> old.status then new.status_changed_at := now(); end if;
  return new;
end $$;
create trigger trg_vendor_subscriptions_before_update before update on public.vendor_subscriptions
  for each row execute function app.vendor_subscriptions_before_update();

create or replace function app.vendor_subscriptions_before_delete() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('sanqo.retention_purge', true), '') = 'on' then return old; end if;
  raise exception 'Subscriptions cannot be deleted; mark them cancelled instead' using errcode = 'P0001';
end $$;
create trigger trg_vendor_subscriptions_before_delete before delete on public.vendor_subscriptions
  for each row execute function app.vendor_subscriptions_before_delete();

-- -----------------------------------------------------------------------------
-- Date and money helpers
-- -----------------------------------------------------------------------------
create or replace function app.vs_interval(p_unit public.interval_unit, p_count integer) returns interval
language sql immutable as $$
  select case p_unit when 'day' then make_interval(days => p_count) when 'week' then make_interval(weeks => p_count)
                     when 'month' then make_interval(months => p_count) else make_interval(years => p_count) end
$$;

-- Payments per year for an interval (weekly 52.18, monthly 12, quarterly 4, annual 1, ...).
create or replace function app.vs_per_year(p_unit public.interval_unit, p_count integer) returns numeric
language sql immutable as $$
  select case p_unit when 'day' then 365.25 / p_count when 'week' then 365.25 / (7.0 * p_count)
                     when 'month' then 12.0 / p_count else 1.0 / p_count end
$$;

create or replace function app.vs_approx_days(p_unit public.interval_unit, p_count integer) returns numeric
language sql immutable as $$
  select 365.25 / app.vs_per_year(p_unit, p_count)
$$;

-- The first payment date on or after p_date (anchor + k × interval, k ≥ 0).
create or replace function app.vs_next_on_or_after(p_anchor date, p_unit public.interval_unit, p_count integer, p_date date)
returns date language plpgsql immutable as $$
declare k integer; d date;
begin
  if p_date <= p_anchor then return p_anchor; end if;
  k := greatest(floor((p_date - p_anchor) / app.vs_approx_days(p_unit, p_count))::integer - 2, 0);
  loop
    d := (p_anchor + app.vs_interval(p_unit, p_count) * k)::date;
    exit when d >= p_date;
    k := k + 1;
  end loop;
  return d;
end $$;

-- Annual equivalent (minor units of the subscription's own currency, half away from zero).
create or replace function app.vs_annual_minor(p_amount bigint, p_unit public.interval_unit, p_count integer) returns bigint
language sql immutable as $$
  select round(p_amount * app.vs_per_year(p_unit, p_count))::bigint
$$;

-- Convert to the caller's base currency at the newest available rate (null if no rate).
create or replace function app.to_base_now(p_amount bigint, p_currency text) returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare v_org uuid := app.current_org(); v_base text; v_fx record;
begin
  if p_amount is null or v_org is null then return null; end if;
  select base_currency into v_base from public.organisation_settings where organisation_id = v_org;
  if p_currency = v_base then return p_amount; end if;
  select * into v_fx from app.find_fx_rate(v_org, p_currency, v_base, app.org_today(v_org));
  return app.convert_minor(p_amount, p_currency, v_base, v_fx.rate);
end $$;

-- Organisation-scoped variant for definer reporting functions and jobs.
create or replace function app.to_base_for(p_org uuid, p_amount bigint, p_currency text) returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare v_base text; v_fx record;
begin
  select base_currency into v_base from public.organisation_settings where organisation_id = p_org;
  if p_currency = v_base then return p_amount; end if;
  select * into v_fx from app.find_fx_rate(p_org, p_currency, v_base, app.org_today(p_org));
  return app.convert_minor(p_amount, p_currency, v_base, v_fx.rate);
end $$;

create or replace function app.can_view_subscription(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.vendor_subscriptions s where s.id = p_id and s.organisation_id = app.current_org()
                  and (s.owner_user_id = auth.uid() or app.has_permission('subscriptions.view')
                       or app.has_permission('subscriptions.manage')))
$$;

create or replace function app.vs_event(p_s public.vendor_subscriptions, p_event text, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.vendor_subscription_events (organisation_id, subscription_id, event, detail, actor_id)
  values (p_s.organisation_id, p_s.id, p_event, coalesce(p_detail, '{}'::jsonb), app.actor_id());
$$;

create or replace function app.vs_record_price_change(p_s public.vendor_subscriptions, p_amount bigint, p_currency text,
  p_effective date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_change bigint; v_pct numeric;
begin
  if p_amount = p_s.amount_minor and p_currency = p_s.currency then return; end if;
  if p_currency = p_s.currency then
    v_change := p_amount - p_s.amount_minor;
    v_pct := round(v_change * 100.0 / p_s.amount_minor, 2);
  end if;
  insert into public.vendor_subscription_price_changes (organisation_id, subscription_id, previous_amount_minor, previous_currency,
    new_amount_minor, new_currency, change_minor, change_pct, effective_date, reason, changed_by)
  values (p_s.organisation_id, p_s.id, p_s.amount_minor, p_s.currency, p_amount, p_currency, v_change, v_pct,
          coalesce(p_effective, app.org_today(p_s.organisation_id)), nullif(left(trim(coalesce(p_reason, '')), 500), ''), app.actor_id());
  perform app.vs_event(p_s, 'price_changed', jsonb_build_object('previous_amount_minor', p_s.amount_minor,
    'previous_currency', p_s.currency, 'new_amount_minor', p_amount, 'new_currency', p_currency, 'change_minor', v_change,
    'change_pct', v_pct, 'effective_date', p_effective));
end $$;

-- -----------------------------------------------------------------------------
-- Register: create and edit
-- -----------------------------------------------------------------------------
-- p keys: name, supplier_name, description, category_id, currency, amount_minor, billing_frequency,
-- interval_unit, interval_count (custom only), start_date, next_payment_date, renewal_date, renewal_term_months,
-- contract_end_date, notice_period_days, auto_renew, owner_user_id, department_id, cost_centre_id, budget_id,
-- payment_method_note, notes, status (create: active|trial), trial_ends_on, reminder_days[], price_change_reason,
-- price_effective_date
create or replace function public.upsert_vendor_subscription(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_s public.vendor_subscriptions; v_old public.vendor_subscriptions;
        v_freq public.billing_frequency := coalesce(nullif(p ->> 'billing_frequency', ''), 'monthly')::public.billing_frequency;
        v_unit public.interval_unit; v_count smallint; v_next date := nullif(p ->> 'next_payment_date', '')::date;
        v_start date; v_currency text := upper(coalesce(nullif(p ->> 'currency', ''), ''));
        v_amount bigint := nullif(p ->> 'amount_minor', '')::bigint; v_owner uuid := nullif(p ->> 'owner_user_id', '')::uuid;
        v_cat uuid := nullif(p ->> 'category_id', '')::uuid; v_dept uuid := nullif(p ->> 'department_id', '')::uuid;
        v_cc uuid := nullif(p ->> 'cost_centre_id', '')::uuid; v_budget uuid := nullif(p ->> 'budget_id', '')::uuid;
        v_days smallint[]; v_changed text[] := '{}'; v_today date;
begin
  v_me := app.require_permission('subscriptions.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'subscriptions');
  v_today := app.org_today(v_org);
  if v_currency = '' then select base_currency into v_currency from public.organisation_settings where organisation_id = v_org; end if;
  if not exists (select 1 from public.currencies where code = v_currency and is_active) then
    raise exception 'Unsupported currency' using errcode = 'P0001';
  end if;
  if v_amount is null or v_amount <= 0 then raise exception 'Enter the recurring amount' using errcode = 'P0001'; end if;
  if v_next is null then raise exception 'Enter the next payment date' using errcode = 'P0001'; end if;
  v_start := coalesce(nullif(p ->> 'start_date', '')::date, v_next);
  if v_next < v_start then raise exception 'The next payment date cannot be before the start date' using errcode = 'P0001'; end if;
  case v_freq
    when 'weekly' then v_unit := 'week'; v_count := 1;
    when 'monthly' then v_unit := 'month'; v_count := 1;
    when 'quarterly' then v_unit := 'month'; v_count := 3;
    when 'semi_annual' then v_unit := 'month'; v_count := 6;
    when 'annual' then v_unit := 'year'; v_count := 1;
    else
      v_unit := coalesce(nullif(p ->> 'interval_unit', ''), 'month')::public.interval_unit;
      v_count := coalesce(nullif(p ->> 'interval_count', '')::smallint, 1);
      if v_unit = 'day' and v_count < 7 then
        raise exception 'Custom intervals must be at least 7 days' using errcode = 'P0001';
      end if;
  end case;
  if v_cat is not null and not exists (select 1 from public.expense_categories where id = v_cat and organisation_id = v_org) then
    raise exception 'Unknown category' using errcode = 'P0001';
  end if;
  if v_dept is not null and not exists (select 1 from public.departments where id = v_dept and organisation_id = v_org) then
    raise exception 'Unknown department' using errcode = 'P0001';
  end if;
  if v_cc is not null and not exists (select 1 from public.cost_centres where id = v_cc and organisation_id = v_org) then
    raise exception 'Unknown cost centre' using errcode = 'P0001';
  end if;
  if v_budget is not null and not exists (select 1 from public.budgets where id = v_budget and organisation_id = v_org) then
    raise exception 'Unknown budget' using errcode = 'P0001';
  end if;
  if v_owner is not null and not exists (select 1 from public.memberships where organisation_id = v_org and user_id = v_owner
                                          and status = 'active') then
    raise exception 'The owner must be an active member of the company' using errcode = 'P0001';
  end if;
  if p ? 'reminder_days' and jsonb_typeof(p -> 'reminder_days') = 'array' and jsonb_array_length(p -> 'reminder_days') > 0 then
    v_days := array(select distinct x::smallint from jsonb_array_elements_text(p -> 'reminder_days') x order by 1 desc);
  end if;

  if p_id is null then
    perform app.audit_context('vendor_subscription.created');
    insert into public.vendor_subscriptions (organisation_id, name, supplier_name, description, category_id, currency, amount_minor,
      billing_frequency, interval_unit, interval_count, start_date, billing_anchor_date, next_payment_date, renewal_date,
      renewal_term_months, contract_end_date, notice_period_days, auto_renew, owner_user_id, department_id, cost_centre_id,
      budget_id, payment_method_note, notes, status, trial_ends_on, reminder_days, created_by)
    values (v_org, trim(p ->> 'name'), trim(p ->> 'supplier_name'), nullif(trim(coalesce(p ->> 'description', '')), ''), v_cat,
      v_currency, v_amount, v_freq, v_unit, v_count, v_start, v_next, app.vs_next_on_or_after(v_next, v_unit, v_count, v_today),
      nullif(p ->> 'renewal_date', '')::date, nullif(p ->> 'renewal_term_months', '')::smallint,
      nullif(p ->> 'contract_end_date', '')::date, coalesce(nullif(p ->> 'notice_period_days', '')::smallint, 0),
      coalesce((p ->> 'auto_renew')::boolean, true), v_owner, v_dept, v_cc, v_budget,
      nullif(trim(coalesce(p ->> 'payment_method_note', '')), ''), nullif(trim(coalesce(p ->> 'notes', '')), ''),
      case when p ->> 'status' = 'trial' then 'trial' else 'active' end::public.vendor_subscription_status,
      nullif(p ->> 'trial_ends_on', '')::date, v_days, auth.uid())
    returning * into v_s;
    perform app.vs_event(v_s, 'created', jsonb_build_object('amount_minor', v_amount, 'currency', v_currency, 'frequency', v_freq));
    return v_s.id;
  end if;

  select * into v_old from public.vendor_subscriptions where id = p_id and organisation_id = v_org for update;
  if v_old.id is null then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
  perform app.audit_context('vendor_subscription.updated');
  -- Price history first (it reads the current amount).
  perform app.vs_record_price_change(v_old, v_amount, v_currency, nullif(p ->> 'price_effective_date', '')::date,
    coalesce(nullif(p ->> 'price_change_reason', ''), 'Updated in the register'));
  update public.vendor_subscriptions set
    name = trim(p ->> 'name'), supplier_name = trim(p ->> 'supplier_name'),
    description = nullif(trim(coalesce(p ->> 'description', '')), ''), category_id = v_cat, currency = v_currency,
    amount_minor = v_amount, billing_frequency = v_freq, interval_unit = v_unit, interval_count = v_count, start_date = v_start,
    -- Editing the next payment date re-anchors the schedule; otherwise the original anchor is kept.
    billing_anchor_date = case when v_next is distinct from v_old.next_payment_date or v_unit <> v_old.interval_unit
                                    or v_count <> v_old.interval_count then v_next else billing_anchor_date end,
    next_payment_date = case when v_next is distinct from v_old.next_payment_date or v_unit <> v_old.interval_unit
                                  or v_count <> v_old.interval_count then app.vs_next_on_or_after(v_next, v_unit, v_count, v_today)
                             else next_payment_date end,
    renewal_date = nullif(p ->> 'renewal_date', '')::date, renewal_term_months = nullif(p ->> 'renewal_term_months', '')::smallint,
    contract_end_date = nullif(p ->> 'contract_end_date', '')::date,
    notice_period_days = coalesce(nullif(p ->> 'notice_period_days', '')::smallint, 0),
    auto_renew = coalesce((p ->> 'auto_renew')::boolean, auto_renew), owner_user_id = v_owner, department_id = v_dept,
    cost_centre_id = v_cc, budget_id = v_budget, payment_method_note = nullif(trim(coalesce(p ->> 'payment_method_note', '')), ''),
    notes = nullif(trim(coalesce(p ->> 'notes', '')), ''), trial_ends_on = nullif(p ->> 'trial_ends_on', '')::date,
    reminder_days = v_days
   where id = p_id returning * into v_s;
  v_changed := array_remove(array[
    case when v_s.renewal_date is distinct from v_old.renewal_date then 'renewal_date' end,
    case when v_s.contract_end_date is distinct from v_old.contract_end_date then 'contract_end_date' end,
    case when v_s.notice_period_days is distinct from v_old.notice_period_days then 'notice_period_days' end,
    case when v_s.auto_renew is distinct from v_old.auto_renew then 'auto_renew' end,
    case when v_s.owner_user_id is distinct from v_old.owner_user_id then 'owner' end,
    case when v_s.billing_anchor_date is distinct from v_old.billing_anchor_date or v_s.interval_unit <> v_old.interval_unit
              or v_s.interval_count <> v_old.interval_count then 'billing_schedule' end,
    case when v_s.budget_id is distinct from v_old.budget_id or v_s.department_id is distinct from v_old.department_id
              or v_s.cost_centre_id is distinct from v_old.cost_centre_id or v_s.category_id is distinct from v_old.category_id then 'coding' end,
    case when v_s.name <> v_old.name or v_s.supplier_name <> v_old.supplier_name or v_s.description is distinct from v_old.description
              or v_s.notes is distinct from v_old.notes or v_s.payment_method_note is distinct from v_old.payment_method_note then 'details' end
  ], null);
  if cardinality(v_changed) > 0 then
    perform app.vs_event(v_s, 'updated', jsonb_build_object('changed', to_jsonb(v_changed),
      'renewal_date', v_s.renewal_date, 'previous_renewal_date', v_old.renewal_date));
  end if;
  return v_s.id;
exception
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Please check the values entered (dates, amounts and numbers)' using errcode = 'P0001';
  when check_violation then
    raise exception 'Please check the details. Never enter card numbers or security codes; the contract end cannot be before the start.'
      using errcode = 'P0001';
end $$;

create or replace function public.record_vendor_price_change(p_id uuid, p_amount_minor bigint, p_currency text,
  p_effective_date date, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_s public.vendor_subscriptions; v_cur text := upper(coalesce(nullif(p_currency, ''), ''));
begin
  v_me := app.require_permission('subscriptions.manage');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'subscriptions');
  select * into v_s from public.vendor_subscriptions where id = p_id and organisation_id = v_me.organisation_id for update;
  if v_s.id is null then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
  if v_cur = '' then v_cur := v_s.currency; end if;
  if p_amount_minor is null or p_amount_minor <= 0 then raise exception 'Enter the new amount' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.currencies where code = v_cur and is_active) then raise exception 'Unsupported currency' using errcode = 'P0001'; end if;
  if p_amount_minor = v_s.amount_minor and v_cur = v_s.currency then raise exception 'The price has not changed' using errcode = 'P0001'; end if;
  perform app.audit_context('vendor_subscription.price_changed', p_reason);
  perform app.vs_record_price_change(v_s, p_amount_minor, v_cur, p_effective_date, p_reason);
  update public.vendor_subscriptions set amount_minor = p_amount_minor, currency = v_cur where id = v_s.id;
end $$;

-- Lifecycle. p keys: effective_date, notice_date, supplier_confirmed, supplier_reference, reason.
-- "Cancelled" records the decision in Sanqo; whether the supplier has confirmed is tracked separately.
create or replace function public.set_vendor_subscription_status(p_id uuid, p_status public.vendor_subscription_status, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_s public.vendor_subscriptions; v_today date; v_eff date := nullif(p ->> 'effective_date', '')::date;
        v_reason text := nullif(left(trim(coalesce(p ->> 'reason', '')), 500), '');
begin
  v_me := app.require_permission('subscriptions.manage');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'subscriptions');
  select * into v_s from public.vendor_subscriptions where id = p_id and organisation_id = v_me.organisation_id for update;
  if v_s.id is null then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
  v_today := app.org_today(v_s.organisation_id);
  if p_status = 'expired' then raise exception 'Subscriptions expire automatically when their contract ends' using errcode = 'P0001'; end if;
  if not app.valid_vs_transition(v_s.status, p_status) or p_status = v_s.status then
    raise exception 'A % subscription cannot be changed to %', replace(v_s.status::text, '_', ' '), replace(p_status::text, '_', ' ')
      using errcode = 'P0001';
  end if;
  if p_status = 'pending_cancellation' then
    if v_eff is null or v_eff < v_today then raise exception 'Enter the date the cancellation takes effect (today or later)' using errcode = 'P0001'; end if;
  elsif p_status = 'cancelled' then
    v_eff := coalesce(v_eff, v_today);
    if v_eff > v_today then
      raise exception 'For a future end date, mark it as "Pending cancellation" instead' using errcode = 'P0001';
    end if;
  end if;
  perform app.audit_context('vendor_subscription.status_changed', v_reason);
  update public.vendor_subscriptions set status = p_status,
    cancellation_effective_date = case when p_status in ('pending_cancellation', 'cancelled') then v_eff
                                       when p_status = 'active' then null else cancellation_effective_date end,
    cancellation_notice_date = case when p_status in ('pending_cancellation', 'cancelled')
                                    then coalesce(nullif(p ->> 'notice_date', '')::date, cancellation_notice_date, v_today)
                                    when p_status = 'active' then null else cancellation_notice_date end,
    supplier_cancellation_confirmed = case when p_status in ('pending_cancellation', 'cancelled')
                                           then coalesce((p ->> 'supplier_confirmed')::boolean, false)
                                           when p_status = 'active' then false else supplier_cancellation_confirmed end,
    supplier_cancellation_reference = case when p_status in ('pending_cancellation', 'cancelled')
                                           then nullif(left(trim(coalesce(p ->> 'supplier_reference', '')), 120), '')
                                           when p_status = 'active' then null else supplier_cancellation_reference end,
    next_payment_date = case when p_status = 'active' then app.vs_next_on_or_after(billing_anchor_date, interval_unit, interval_count, v_today)
                             else next_payment_date end
   where id = v_s.id returning * into v_s;
  perform app.vs_event(v_s, 'status_changed', jsonb_build_object('status', p_status, 'reason', v_reason,
    'effective_date', v_s.cancellation_effective_date, 'supplier_confirmed', v_s.supplier_cancellation_confirmed));
end $$;

-- Record an approved expense as an actual payment of a subscription (or unlink with null).
create or replace function public.link_expense_to_subscription(p_expense_id uuid, p_subscription_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_e public.expenses; v_s public.vendor_subscriptions;
begin
  v_me := app.require_permission('subscriptions.manage');
  perform app.require_writable(v_me.organisation_id);
  if not app.can_view_expense(p_expense_id) then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  select * into v_e from public.expenses where id = p_expense_id for update;
  perform app.require_feature(v_me.organisation_id, 'subscriptions');
  if p_subscription_id is not null then
    select * into v_s from public.vendor_subscriptions where id = p_subscription_id and organisation_id = v_me.organisation_id;
    if v_s.id is null then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
    if v_e.status <> 'approved' then raise exception 'Only approved expenses can be recorded as subscription payments' using errcode = 'P0001'; end if;
  else
    select * into v_s from public.vendor_subscriptions where id = v_e.vendor_subscription_id;
  end if;
  perform app.audit_context(case when p_subscription_id is null then 'expense.unlinked_from_subscription' else 'expense.linked_to_subscription' end);
  update public.expenses set vendor_subscription_id = p_subscription_id where id = v_e.id;
  if v_s.id is not null then
    perform app.vs_event(v_s, case when p_subscription_id is null then 'payment_unlinked' else 'payment_linked' end,
      jsonb_build_object('expense_id', v_e.id));
  end if;
end $$;

create or replace function public.review_subscription_duplicate(p_a uuid, p_b uuid, p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_permission('subscriptions.manage');
  perform app.require_writable(v_me.organisation_id);
  if (select count(*) from public.vendor_subscriptions where id in (p_a, p_b) and organisation_id = v_me.organisation_id) <> 2 or p_a = p_b then
    raise exception 'Subscription not found' using errcode = 'P0002';
  end if;
  perform app.audit_context('vendor_subscription.duplicate_dismissed', p_note);
  insert into public.vendor_subscription_duplicate_reviews (organisation_id, subscription_a, subscription_b, note, reviewed_by)
  values (v_me.organisation_id, least(p_a, p_b), greatest(p_a, p_b), nullif(left(trim(coalesce(p_note, '')), 500), ''), auth.uid())
  on conflict (subscription_a, subscription_b) do nothing;
end $$;

create or replace function public.update_subscription_reminder_defaults(p_days smallint[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  if not (app.has_permission('org.manage_settings') or app.has_permission('subscriptions.manage')) then
    raise exception 'Permission denied (renewal reminders). Administrator roles require two-step verification.' using errcode = '42501';
  end if;
  perform app.require_writable(v_me.organisation_id);
  perform app.audit_context('organisation.reminder_defaults_updated');
  update public.organisation_settings set subscription_reminder_days = array(select distinct x from unnest(p_days) x order by 1 desc),
         updated_by = auth.uid() where organisation_id = v_me.organisation_id;
exception when check_violation or null_value_not_allowed then
  raise exception 'Choose between 1 and 10 reminder days, each from 0 to 365' using errcode = 'P0001';
end $$;

-- -----------------------------------------------------------------------------
-- Calendar events (security invoker: only subscriptions the caller may see)
-- -----------------------------------------------------------------------------
create or replace function public.vendor_subscription_calendar(p_from date, p_to date) returns table (
  subscription_id uuid, kind text, event_date date, amount_minor bigint, currency char(3), name text, supplier_name text,
  status public.vendor_subscription_status, owner_user_id uuid, category_id uuid)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Choose a date range of up to 400 days' using errcode = 'P0001';
  end if;
  return query
  with s as (select v.* from public.vendor_subscriptions v where v.organisation_id = app.current_org()
               and v.status in ('active', 'trial', 'pending_cancellation', 'paused'))
  -- Expected payments (paused subscriptions have none).
  select s.id, 'payment'::text, occ.d, s.amount_minor, s.currency, s.name, s.supplier_name, s.status, s.owner_user_id, s.category_id
    from s cross join lateral (
      select (s.billing_anchor_date + app.vs_interval(s.interval_unit, s.interval_count) * k)::date as d
        from generate_series(greatest(floor((p_from - s.billing_anchor_date) / app.vs_approx_days(s.interval_unit, s.interval_count))::integer - 2, 0),
                             greatest(ceil((p_to - s.billing_anchor_date) / app.vs_approx_days(s.interval_unit, s.interval_count))::integer + 2, 0)) k) occ
   where s.status <> 'paused' and occ.d between p_from and p_to and occ.d >= s.billing_anchor_date
     and (s.contract_end_date is null or occ.d <= s.contract_end_date)
     and (s.status <> 'pending_cancellation' or occ.d <= s.cancellation_effective_date)
  union all
  -- Renewals (rolled forward by the term for auto-renewing contracts) and their notice deadlines.
  select s.id, x.kind, x.d, case when x.kind = 'renewal' then s.amount_minor end, s.currency, s.name, s.supplier_name, s.status,
         s.owner_user_id, s.category_id
    from s cross join lateral (
      select r.kind, r.d from (
        select 'renewal'::text as kind, (s.renewal_date + make_interval(months => coalesce(s.renewal_term_months, 12)) * k)::date as d
          from generate_series(0, case when s.auto_renew then 8 else 0 end) k
        union all
        select 'notice_deadline', ((s.renewal_date + make_interval(months => coalesce(s.renewal_term_months, 12)) * k)::date - s.notice_period_days)
          from generate_series(0, case when s.auto_renew then 8 else 0 end) k
         where s.auto_renew and s.notice_period_days > 0) r) x
   where s.renewal_date is not null and s.status <> 'pending_cancellation' and x.d between p_from and p_to
     and (s.contract_end_date is null or x.d <= s.contract_end_date)
  union all
  select s.id, 'contract_end', s.contract_end_date, null::bigint, s.currency, s.name, s.supplier_name, s.status, s.owner_user_id, s.category_id
    from s where s.contract_end_date between p_from and p_to
  union all
  select s.id, 'cancellation_effective', s.cancellation_effective_date, null::bigint, s.currency, s.name, s.supplier_name, s.status,
         s.owner_user_id, s.category_id
    from s where s.status = 'pending_cancellation' and s.cancellation_effective_date between p_from and p_to
  order by 3, 6;
end $$;

-- -----------------------------------------------------------------------------
-- Register view, insights and reporting
-- -----------------------------------------------------------------------------
create view public.vendor_subscription_register with (security_invoker = true) as
with t as (select (now() at time zone st.timezone)::date as today, st.organisation_id, st.base_currency
             from public.organisation_settings st where st.organisation_id = (select app.current_org()))
select s.id, s.organisation_id, s.name, s.supplier_name, s.supplier_normalised, s.description, s.category_id, c.name as category_name,
       s.currency, s.amount_minor, s.billing_frequency, s.interval_unit, s.interval_count, s.start_date, s.billing_anchor_date,
       s.next_payment_date, s.renewal_date, s.renewal_term_months, s.contract_end_date, s.notice_period_days, s.auto_renew,
       s.owner_user_id, p.full_name as owner_name, s.department_id, d.name as department_name, s.cost_centre_id,
       cc.code as cost_centre_code, cc.name as cost_centre_name, s.budget_id, b.name as budget_name, s.payment_method_note, s.notes,
       s.status, s.trial_ends_on, s.cancellation_notice_date, s.cancellation_effective_date, s.supplier_cancellation_confirmed,
       s.supplier_cancellation_reference, s.status_changed_at, s.reminder_days, s.created_at, s.updated_at,
       app.vs_annual_minor(s.amount_minor, s.interval_unit, s.interval_count) as annual_minor,
       round(app.vs_annual_minor(s.amount_minor, s.interval_unit, s.interval_count) / 12.0)::bigint as monthly_minor,
       t.base_currency,
       app.to_base_now(app.vs_annual_minor(s.amount_minor, s.interval_unit, s.interval_count), s.currency) as annual_base_minor,
       app.to_base_now(round(app.vs_annual_minor(s.amount_minor, s.interval_unit, s.interval_count) / 12.0)::bigint, s.currency) as monthly_base_minor,
       case when s.auto_renew and s.renewal_date is not null then s.renewal_date - s.notice_period_days end as notice_deadline,
       case
         when s.status in ('cancelled', 'expired') then null
         when s.auto_renew and s.renewal_date is not null and s.notice_period_days > 0
              and t.today > s.renewal_date - s.notice_period_days and t.today <= s.renewal_date then 'notice_passed'
         when s.auto_renew and s.renewal_date is not null and s.notice_period_days > 0
              and s.renewal_date - s.notice_period_days between t.today and t.today + 30 then 'notice_soon'
         when s.contract_end_date between t.today and t.today + 60 then 'ending_soon'
         when s.renewal_date between t.today and t.today + 30 then 'renewal_soon'
         when s.owner_user_id is null then 'no_owner'
       end as risk_code,
       (select pc.change_minor from public.vendor_subscription_price_changes pc where pc.subscription_id = s.id
         order by pc.created_at desc limit 1) as last_change_minor,
       (select pc.change_pct from public.vendor_subscription_price_changes pc where pc.subscription_id = s.id
         order by pc.created_at desc limit 1) as last_change_pct,
       (select pc.created_at from public.vendor_subscription_price_changes pc where pc.subscription_id = s.id
         order by pc.created_at desc limit 1) as last_change_at
  from public.vendor_subscriptions s
  join t on t.organisation_id = s.organisation_id
  left join public.expense_categories c on c.id = s.category_id
  left join public.profiles p on p.id = s.owner_user_id
  left join public.departments d on d.id = s.department_id
  left join public.cost_centres cc on cc.id = s.cost_centre_id
  left join public.budgets b on b.id = s.budget_id;

-- Rule-based duplicate detection (never changes anything).
create or replace function public.vendor_subscription_duplicates() returns table (
  subscription_a uuid, name_a text, subscription_b uuid, name_b text, supplier_name text, reasons text[], score integer)
language sql stable security invoker set search_path = '' as $$
  with s as (select v.id, v.name, v.supplier_name, v.supplier_normalised, v.category_id, v.status, v.currency,
                    app.vs_annual_minor(v.amount_minor, v.interval_unit, v.interval_count) as annual,
                    app.to_base_now(app.vs_annual_minor(v.amount_minor, v.interval_unit, v.interval_count), v.currency) as annual_base
               from public.vendor_subscriptions v
              where v.organisation_id = app.current_org() and v.status in ('active', 'trial', 'paused', 'pending_cancellation')),
  pairs as (
    select a.id as a_id, a.name as a_name, b.id as b_id, b.name as b_name, a.supplier_name,
           a.supplier_normalised = b.supplier_normalised as same_supplier,
           extensions.similarity(lower(a.name), lower(b.name)) as name_sim,
           a.category_id is not null and a.category_id = b.category_id as same_category,
           case when a.currency = b.currency then abs(a.annual - b.annual) <= 0.15 * greatest(a.annual, b.annual)
                when a.annual_base is not null and b.annual_base is not null
                  then abs(a.annual_base - b.annual_base) <= 0.15 * greatest(a.annual_base, b.annual_base)
                else false end as similar_cost,
           a.status <> 'paused' and b.status <> 'paused' as both_billing
      from s a join s b on a.id < b.id)
  select a_id, a_name, b_id, b_name, supplier_name,
         array_remove(array[case when same_supplier then 'Same supplier' end,
                            case when name_sim >= 0.35 then 'Similar name' end,
                            case when same_category then 'Same category' end,
                            case when similar_cost then 'Similar recurring cost' end,
                            case when both_billing then 'Both currently billing' end], null),
         (same_supplier::int * 2 + (name_sim >= 0.35)::int * 2 + same_category::int + similar_cost::int + both_billing::int)
    from pairs
   where ((same_supplier and (name_sim >= 0.35 or same_category or similar_cost))
          or (name_sim >= 0.6 and similar_cost))
     and not exists (select 1 from public.vendor_subscription_duplicate_reviews r
                      where r.subscription_a = least(a_id, b_id) and r.subscription_b = greatest(a_id, b_id))
   order by 7 desc, 2
$$;

-- Future occurrences not yet covered by a recorded (linked) expense, in the subscription's currency.
create or replace function app.vs_forecast(p_s public.vendor_subscriptions, p_from date, p_to date,
  out occurrences integer, out amount_minor bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_window integer; d date; v_end date;
begin
  occurrences := 0; amount_minor := 0;
  if p_s.status not in ('active', 'trial', 'pending_cancellation') or p_to < p_from then return; end if;
  v_window := least(7, floor(app.vs_approx_days(p_s.interval_unit, p_s.interval_count) / 2))::integer;
  v_end := least(p_to, coalesce(p_s.contract_end_date, p_to),
                 case when p_s.status = 'pending_cancellation' then p_s.cancellation_effective_date else p_to end);
  d := app.vs_next_on_or_after(p_s.billing_anchor_date, p_s.interval_unit, p_s.interval_count, p_from);
  while d <= v_end and occurrences < 1000 loop
    if not exists (select 1 from public.expenses e where e.vendor_subscription_id = p_s.id
                    and e.status in ('submitted', 'approved') and e.expense_date between d - v_window and d + v_window) then
      occurrences := occurrences + 1;
      amount_minor := amount_minor + p_s.amount_minor;
    end if;
    d := app.vs_next_on_or_after(p_s.billing_anchor_date, p_s.interval_unit, p_s.interval_count, d + 1);
  end loop;
end $$;

-- Dashboard figures in the base currency (the explicit reporting currency).
create or replace function public.vendor_subscription_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_today date; v_base text;
begin
  v_me := app.require_member();
  if not (app.has_permission('subscriptions.view') or app.has_permission('subscriptions.manage')) then
    raise exception 'Permission denied (subscriptions.view). Administrator roles require two-step verification.' using errcode = '42501';
  end if;
  v_org := v_me.organisation_id;
  v_today := app.org_today(v_org);
  select base_currency into v_base from public.organisation_settings where organisation_id = v_org;
  return (
    with s as (select v.*, app.vs_annual_minor(v.amount_minor, v.interval_unit, v.interval_count) as annual,
                      app.to_base_for(v_org, app.vs_annual_minor(v.amount_minor, v.interval_unit, v.interval_count), v.currency) as annual_base,
                      (select f.amount_minor from app.vs_forecast(v, v_today, v_today + 365) f) as forecast_12m
                 from public.vendor_subscriptions v where v.organisation_id = v_org),
         live as (select * from s where status in ('active', 'trial', 'pending_cancellation'))
    select jsonb_build_object(
      'currency', v_base, 'today', v_today,
      'active_count', (select count(*) from s where status in ('active', 'trial', 'pending_cancellation', 'paused')),
      'trial_count', (select count(*) from s where status = 'trial'),
      'paused_count', (select count(*) from s where status = 'paused'),
      'annual_base_minor', (select coalesce(sum(annual_base), 0) from live where annual_base is not null),
      'monthly_base_minor', (select round(coalesce(sum(annual_base), 0) / 12.0) from live where annual_base is not null),
      'unconverted', coalesce((select jsonb_agg(jsonb_build_object('currency', currency, 'annual_minor', annual, 'count', n)) from (
          select currency, sum(annual) as annual, count(*) as n from live where annual_base is null group by currency) u), '[]'::jsonb),
      'by_currency', coalesce((select jsonb_agg(jsonb_build_object('currency', currency, 'annual_minor', annual, 'count', n) order by currency) from (
          select currency, sum(annual) as annual, count(*) as n from live group by currency) u), '[]'::jsonb),
      'renewals_30', (select count(*) from live where renewal_date between v_today and v_today + 30),
      'renewals_90', (select count(*) from live where renewal_date between v_today and v_today + 90),
      'deadlines_30', (select count(*) from live where auto_renew and notice_period_days > 0
                         and renewal_date - notice_period_days between v_today and v_today + 30),
      'cancelled_12m', (select count(*) from s where status = 'cancelled' and coalesce(cancellation_effective_date, v_today) >= v_today - 365),
      'cancelled_annual_base_minor', (select coalesce(sum(annual_base), 0) from s where status = 'cancelled'
                                        and coalesce(cancellation_effective_date, v_today) >= v_today - 365),
      'increases_90', (select count(*) from public.vendor_subscription_price_changes pc where pc.organisation_id = v_org
                         and pc.change_minor > 0 and pc.created_at >= now() - interval '90 days'),
      'forecast_12m_base_minor', (select coalesce(sum(app.to_base_for(v_org, forecast_12m, currency)), 0) from live
                                    where app.to_base_for(v_org, forecast_12m, currency) is not null),
      'actual_12m_base_minor', (select coalesce(sum(e.base_amount_minor), 0) from public.expenses e
                                 join public.vendor_subscriptions v on v.id = e.vendor_subscription_id
                                 where e.organisation_id = v_org and e.status = 'approved' and e.expense_date >= v_today - 365),
      'by_category', coalesce((select jsonb_agg(x order by x.annual_base_minor desc) from (
          select coalesce(c.name, 'Uncategorised') as label, count(*) as count, sum(live.annual_base) as annual_base_minor
            from live left join public.expense_categories c on c.id = live.category_id
           where live.annual_base is not null group by 1) x), '[]'::jsonb),
      'by_supplier', coalesce((select jsonb_agg(x order by x.annual_base_minor desc) from (
          select min(supplier_name) as label, count(*) as count, sum(annual_base) as annual_base_minor
            from live where annual_base is not null group by supplier_normalised order by 3 desc limit 10) x), '[]'::jsonb)));
end $$;

-- Supplier spending analysis: expected (annualised) vs actual recorded payments.
create or replace function public.vendor_supplier_analysis() returns table (
  supplier text, subscriptions integer, active integer, annual_base_minor bigint, unconverted integer,
  actual_12m_base_minor bigint, last_payment date, increases integer)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_today date;
begin
  v_me := app.require_member();
  if not (app.has_permission('subscriptions.view') or app.has_permission('subscriptions.manage')) then
    raise exception 'Permission denied (subscriptions.view). Administrator roles require two-step verification.' using errcode = '42501';
  end if;
  v_org := v_me.organisation_id;
  v_today := app.org_today(v_org);
  return query
    select min(v.supplier_name), count(*)::integer,
           count(*) filter (where v.status in ('active', 'trial', 'pending_cancellation'))::integer,
           coalesce(sum(app.to_base_for(v_org, app.vs_annual_minor(v.amount_minor, v.interval_unit, v.interval_count), v.currency))
                    filter (where v.status in ('active', 'trial', 'pending_cancellation')), 0)::bigint,
           (count(*) filter (where v.status in ('active', 'trial', 'pending_cancellation')
              and app.to_base_for(v_org, v.amount_minor, v.currency) is null))::integer,
           coalesce((select sum(e.base_amount_minor) from public.expenses e
                      where e.vendor_subscription_id = any (array_agg(v.id)) and e.status = 'approved'
                        and e.expense_date >= v_today - 365), 0)::bigint,
           (select max(e.expense_date) from public.expenses e where e.vendor_subscription_id = any (array_agg(v.id)) and e.status = 'approved'),
           (select count(*) from public.vendor_subscription_price_changes pc where pc.subscription_id = any (array_agg(v.id))
              and pc.change_minor > 0)::integer
      from public.vendor_subscriptions v
     where v.organisation_id = v_org
     group by v.supplier_normalised
     order by 4 desc, 1;
end $$;

-- Actual payments recorded against one subscription (summary rows only).
create or replace function public.vendor_subscription_payments(p_id uuid) returns table (
  expense_id uuid, reference text, expense_date date, currency char(3), amount_minor bigint, base_amount_minor bigint,
  status public.expense_status, employee_name text)
language plpgsql stable security definer set search_path = '' as $$
declare v_all boolean;
begin
  if not app.can_view_subscription(p_id) then raise exception 'Subscription not found' using errcode = 'P0002'; end if;
  -- Subscription viewers see every recorded payment; an owner without that permission sees only
  -- the expenses they could open anyway (their own, their team's, ones they approve).
  v_all := app.has_permission('subscriptions.view') or app.has_permission('subscriptions.manage');
  return query select e.id, e.reference, e.expense_date, e.currency, e.amount_minor, e.base_amount_minor, e.status, p.full_name
    from public.expenses e left join public.profiles p on p.id = e.employee_id
   where e.vendor_subscription_id = p_id and e.status <> 'archived' and (v_all or app.can_view_expense(e.id))
   order by e.expense_date desc;
end $$;

-- Recurring forecast per visible budget (budget currency = base), from today to the budget's end.
create or replace function public.subscription_budget_forecast() returns table (
  budget_id uuid, forecast_minor bigint, subscriptions integer, unconverted integer)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_today date;
begin
  v_me := app.require_member();
  v_org := v_me.organisation_id;
  v_today := app.org_today(v_org);
  return query
    select b.id,
           coalesce(sum(app.to_base_for(v_org, f.amount_minor, v.currency)), 0)::bigint,
           count(v.id)::integer,
           (count(v.id) filter (where f.amount_minor > 0 and app.to_base_for(v_org, f.amount_minor, v.currency) is null))::integer
      from public.budgets b
      join public.vendor_subscriptions v on v.budget_id = b.id and v.status in ('active', 'trial', 'pending_cancellation')
      cross join lateral app.vs_forecast(v, greatest(v_today, b.period_start), b.period_end) f
     where b.organisation_id = v_org and b.period_end >= v_today
       and (app.has_permission('budgets.view') or app.has_permission('budgets.manage') or b.owner_user_id = auth.uid())
       and app.feature_enabled(v_org, 'subscriptions')
     group by b.id;
end $$;

-- -----------------------------------------------------------------------------
-- Daily job (service role): schedule upkeep, lifecycle, reminders — idempotent.
-- -----------------------------------------------------------------------------
create or replace function public.process_vendor_subscriptions() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.vendor_subscriptions; v_today date; v_offsets smallint[]; v_next date; v_renew date; v_kind text; v_date date;
        v_due smallint[]; v_chosen smallint; v_id uuid; v_user uuid; v_title text; v_body text;
        v_reminders integer := 0; v_renewed integer := 0; v_ended integer := 0; v_advanced integer := 0;
begin
  for s in select v.* from public.vendor_subscriptions v
            where v.status in ('active', 'trial', 'pending_cancellation', 'paused')
              and app.feature_enabled(v.organisation_id, 'subscriptions')
              and app.org_access_state(v.organisation_id) = 'full'
            order by v.organisation_id
            for update skip locked loop
    v_today := app.org_today(s.organisation_id);
    perform set_config('sanqo.actor', '', true);

    -- 1. Lifecycle: notice taking effect, fixed contracts ending.
    if s.status = 'pending_cancellation' and s.cancellation_effective_date < v_today then
      perform set_config('sanqo.audit_event', 'vendor_subscription.cancellation_effective', true);
      update public.vendor_subscriptions set status = 'cancelled' where id = s.id returning * into s;
      perform app.vs_event(s, 'cancellation_effective', jsonb_build_object('effective_date', s.cancellation_effective_date));
      v_ended := v_ended + 1;
      continue;
    end if;
    if (s.contract_end_date is not null and s.contract_end_date < v_today)
       or (not s.auto_renew and s.contract_end_date is null and s.renewal_date is not null and s.renewal_date < v_today) then
      perform set_config('sanqo.audit_event', 'vendor_subscription.expired', true);
      update public.vendor_subscriptions set status = 'expired' where id = s.id returning * into s;
      perform app.vs_event(s, 'expired', jsonb_build_object('ended_on', coalesce(s.contract_end_date, s.renewal_date)));
      v_ended := v_ended + 1;
      continue;
    end if;

    -- 2. Auto-renewal: roll the renewal date forward by the term (default 12 months).
    if s.auto_renew and s.renewal_date is not null and s.renewal_date < v_today then
      v_renew := s.renewal_date;
      while v_renew < v_today loop v_renew := (v_renew + make_interval(months => coalesce(s.renewal_term_months, 12)))::date; end loop;
      perform set_config('sanqo.audit_event', 'vendor_subscription.renewed', true);
      update public.vendor_subscriptions set renewal_date = v_renew where id = s.id;
      perform app.vs_event(s, 'renewed', jsonb_build_object('previous_renewal_date', s.renewal_date, 'renewal_date', v_renew,
        'note', 'Renewal date rolled forward automatically. No payment has been recorded.'));
      s.renewal_date := v_renew;
      v_renewed := v_renewed + 1;
    end if;

    -- 3. Expected payment schedule (a forecast only; payments are recorded as expenses).
    v_next := app.vs_next_on_or_after(s.billing_anchor_date, s.interval_unit, s.interval_count, v_today);
    if v_next is distinct from s.next_payment_date then
      perform set_config('sanqo.audit_event', 'vendor_subscription.schedule_advanced', true);
      update public.vendor_subscriptions set next_payment_date = v_next where id = s.id;
      v_advanced := v_advanced + 1;
    end if;

    -- 4. Reminders: one per event at the closest due offset; missed larger offsets are marked skipped.
    select coalesce(s.reminder_days, st.subscription_reminder_days) into v_offsets
      from public.organisation_settings st where st.organisation_id = s.organisation_id;
    for v_kind, v_date in
      select k, d from (values
        ('renewal', case when s.status <> 'pending_cancellation' then s.renewal_date end),
        ('notice_deadline', case when s.status <> 'pending_cancellation' and s.auto_renew and s.notice_period_days > 0
                                 then s.renewal_date - s.notice_period_days end),
        ('contract_end', s.contract_end_date)) x(k, d)
       where d is not null and d >= v_today
    loop
      v_due := array(select o from unnest(v_offsets) o where v_date - o <= v_today order by o);
      continue when cardinality(v_due) = 0;
      v_chosen := v_due[1];
      v_id := null;
      insert into public.vendor_subscription_reminders (organisation_id, subscription_id, kind, event_date, offset_days, status)
      values (s.organisation_id, s.id, v_kind, v_date, v_chosen, 'sent')
      on conflict (subscription_id, kind, event_date, offset_days) do nothing returning id into v_id;
      insert into public.vendor_subscription_reminders (organisation_id, subscription_id, kind, event_date, offset_days, status)
      select s.organisation_id, s.id, v_kind, v_date, o, 'skipped' from unnest(v_due[2:]) o
      on conflict (subscription_id, kind, event_date, offset_days) do nothing;
      -- Only the first time this exact reminder is recorded (safe to retry or run twice a day).
      continue when v_id is null
        or exists (select 1 from public.vendor_subscription_reminders r where r.subscription_id = s.id and r.kind = v_kind
                     and r.event_date = v_date and r.offset_days < v_chosen);
      v_title := case v_kind
        when 'renewal' then 'Renewal ' || case when v_date = v_today then 'today' else 'in ' || (v_date - v_today) || ' days' end || ': ' || s.name
        when 'notice_deadline' then 'Notice deadline ' || case when v_date = v_today then 'today' else 'in ' || (v_date - v_today) || ' days' end || ': ' || s.name
        else 'Contract ends ' || case when v_date = v_today then 'today' else 'in ' || (v_date - v_today) || ' days' end || ': ' || s.name end;
      v_body := case v_kind
        when 'renewal' then s.name || ' (' || s.supplier_name || ') ' || case when s.auto_renew then 'renews automatically' else 'is due for renewal' end
             || ' on ' || to_char(v_date, 'DD/MM/YYYY') || ' at ' || app.format_minor(s.amount_minor, s.currency) || ' per payment.'
        when 'notice_deadline' then 'To stop ' || s.name || ' renewing on ' || to_char(s.renewal_date, 'DD/MM/YYYY')
             || ', notice must reach ' || s.supplier_name || ' by ' || to_char(v_date, 'DD/MM/YYYY') || ' (' || s.notice_period_days || ' days'' notice).'
        else 'The ' || s.name || ' contract with ' || s.supplier_name || ' ends on ' || to_char(v_date, 'DD/MM/YYYY') || '.' end;
      for v_user in
        select distinct u from (
          select s.owner_user_id as u
           where exists (select 1 from public.memberships m where m.organisation_id = s.organisation_id
                          and m.user_id = s.owner_user_id and m.status = 'active')
          union
          select m.user_id from public.memberships m
            join public.member_roles mr on mr.user_id = m.user_id and mr.organisation_id = m.organisation_id
            join public.role_permissions rp on rp.role_id = mr.role_id and rp.permission_code = 'subscriptions.manage'
           where m.organisation_id = s.organisation_id and m.status = 'active') x
         where u is not null
      loop
        perform app.notify(s.organisation_id, v_user, 'subscription.' || v_kind, v_title, v_body, '/subscriptions/' || s.id, null);
      end loop;
      perform app.vs_event(s, 'reminder_sent', jsonb_build_object('kind', v_kind, 'event_date', v_date, 'offset_days', v_chosen));
      v_reminders := v_reminders + 1;
    end loop;
  end loop;
  return jsonb_build_object('reminders', v_reminders, 'renewed', v_renewed, 'ended', v_ended, 'schedules_advanced', v_advanced);
end $$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.vendor_subscriptions enable row level security;
alter table public.vendor_subscription_price_changes enable row level security;
alter table public.vendor_subscription_events enable row level security;
alter table public.vendor_subscription_reminders enable row level security;
alter table public.vendor_subscription_duplicate_reviews enable row level security;

create policy vendor_subscriptions_read on public.vendor_subscriptions for select to authenticated
  using (organisation_id = (select app.current_org())
         and (owner_user_id = (select auth.uid()) or (select app.has_permission('subscriptions.view'))
              or (select app.has_permission('subscriptions.manage'))));
create policy vendor_price_changes_read on public.vendor_subscription_price_changes for select to authenticated
  using (exists (select 1 from public.vendor_subscriptions s where s.id = subscription_id));
create policy vendor_events_read on public.vendor_subscription_events for select to authenticated
  using (exists (select 1 from public.vendor_subscriptions s where s.id = subscription_id));
create policy vendor_reminders_read on public.vendor_subscription_reminders for select to authenticated
  using (exists (select 1 from public.vendor_subscriptions s where s.id = subscription_id));
create policy vendor_duplicate_reviews_read on public.vendor_subscription_duplicate_reviews for select to authenticated
  using (organisation_id = (select app.current_org())
         and ((select app.has_permission('subscriptions.view')) or (select app.has_permission('subscriptions.manage'))));

-- -----------------------------------------------------------------------------
-- Grants (re-applied pattern)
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
  app.requests_i_approve(), app.requests_linked_to_my_approvals(), app.request_usage(uuid),
  app.vs_interval(public.interval_unit, integer), app.vs_per_year(public.interval_unit, integer),
  app.vs_approx_days(public.interval_unit, integer), app.vs_annual_minor(bigint, public.interval_unit, integer),
  app.to_base_now(bigint, text) to authenticated;
grant execute on function public.upsert_vendor_subscription(uuid, jsonb),
  public.record_vendor_price_change(uuid, bigint, text, date, text),
  public.set_vendor_subscription_status(uuid, public.vendor_subscription_status, jsonb),
  public.link_expense_to_subscription(uuid, uuid), public.review_subscription_duplicate(uuid, uuid, text),
  public.update_subscription_reminder_defaults(smallint[]), public.vendor_subscription_calendar(date, date),
  public.vendor_subscription_duplicates(), public.vendor_subscription_summary(), public.vendor_supplier_analysis(),
  public.vendor_subscription_payments(uuid), public.subscription_budget_forecast() to authenticated;
grant execute on function public.get_invitation(text) to anon;
revoke execute on function public.process_vendor_subscriptions() from authenticated;
grant execute on function public.process_vendor_subscriptions() to service_role;
grant execute on all functions in schema app to service_role;
