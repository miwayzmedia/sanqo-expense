-- =============================================================================
-- Sanqo Expense — 0006 Expense lifecycle functions
-- Language: PostgreSQL (plpgsql)
-- Drafts, currency conversion, mileage calculation, documents, AI extraction records,
-- duplicates, policies, budgets checks, submission, approval routing, decisions,
-- withdraw/reopen, comments.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Time, currency and conversion helpers
-- -----------------------------------------------------------------------------
create or replace function app.org_today(p_org uuid) returns date
language sql stable security definer set search_path = '' as $$
  select (now() at time zone s.timezone)::date from public.organisation_settings s where s.organisation_id = p_org
$$;

create or replace function app.fy_start(p_org uuid, p_date date) returns date
language sql stable security definer set search_path = '' as $$
  select case when p_date >= make_date(extract(year from p_date)::int, s.financial_year_start_month, s.financial_year_start_day)
              then make_date(extract(year from p_date)::int, s.financial_year_start_month, s.financial_year_start_day)
              else make_date(extract(year from p_date)::int - 1, s.financial_year_start_month, s.financial_year_start_day) end
    from public.organisation_settings s where s.organisation_id = p_org
$$;

create or replace function app.minor_units(p_currency text) returns integer
language sql stable security definer set search_path = '' as $$
  select minor_units from public.currencies where code = p_currency
$$;

-- Convert an amount in minor units using rate = target units per 1 source unit.
-- round(numeric) in PostgreSQL rounds half away from zero.
create or replace function app.convert_minor(p_amount_minor bigint, p_from text, p_to text, p_rate numeric)
returns bigint language sql stable security definer set search_path = '' as $$
  select case when p_amount_minor is null or p_rate is null then null
              when p_from = p_to then p_amount_minor
              else round(p_amount_minor::numeric * p_rate
                         * power(10::numeric, app.minor_units(p_to) - app.minor_units(p_from)))::bigint end
$$;

-- Best available rate on or before p_date: company rates, then platform reference rates,
-- direct, inverse, or a cross rate via EUR (ECB publishes EUR-based rates).
create or replace function app.find_fx_rate(p_org uuid, p_from text, p_to text, p_date date,
  out rate numeric, out rate_date date, out source text, out rate_id uuid)
language plpgsql stable security definer set search_path = '' as $$
declare r record; a record; b record;
begin
  if p_from = p_to then
    rate := 1; rate_date := p_date; source := 'same_currency'; rate_id := null; return;
  end if;
  -- Company and platform rates, direct or inverse, newest first; company rates win on the same date.
  select x.id, x.rate, x.rate_date, x.source, x.organisation_id, x.from_currency into r
    from public.exchange_rates x
   where (x.organisation_id = p_org or x.organisation_id is null)
     and ((x.from_currency = p_from and x.to_currency = p_to) or (x.from_currency = p_to and x.to_currency = p_from))
     and x.rate_date <= p_date
   order by x.rate_date desc, (x.organisation_id is not null) desc, (x.from_currency = p_from) desc
   limit 1;
  if r.id is not null then
    rate := case when r.from_currency = p_from then r.rate else round(1 / r.rate, 12) end;
    rate_date := r.rate_date;
    source := case when r.organisation_id is not null then 'company:' else 'reference:' end || r.source
              || case when r.from_currency = p_from then '' else ' (inverse)' end;
    rate_id := r.id;
    return;
  end if;
  -- Cross via EUR using platform reference rates published for the same date.
  if p_from <> 'EUR' and p_to <> 'EUR' then
    select fa.rate as ra, fb.rate as rb, fa.rate_date, fa.source into a
      from public.exchange_rates fa
      join public.exchange_rates fb on fb.organisation_id is null and fb.from_currency = 'EUR' and fb.to_currency = p_to
                                   and fb.rate_date = fa.rate_date and fb.source = fa.source
     where fa.organisation_id is null and fa.from_currency = 'EUR' and fa.to_currency = p_from and fa.rate_date <= p_date
     order by fa.rate_date desc limit 1;
    if a.ra is not null then
      rate := round(a.rb / a.ra, 12); rate_date := a.rate_date;
      source := 'reference:' || a.source || ' (cross via EUR)'; rate_id := null;
      return;
    end if;
  end if;
  rate := null; rate_date := null; source := null; rate_id := null;
end $$;

create or replace function app.upsert_merchant(p_org uuid, p_name text, p_tax text, p_actor uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_name text := nullif(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
begin
  if v_name is null then return null; end if;
  select id into v_id from public.merchants where organisation_id = p_org and normalised_name = lower(v_name);
  if v_id is null then
    insert into public.merchants (organisation_id, name, tax_number, created_by)
    values (p_org, left(v_name, 200), nullif(trim(p_tax), ''), p_actor)
    on conflict (organisation_id, normalised_name) do update set name = public.merchants.name
    returning id into v_id;
  elsif nullif(trim(p_tax), '') is not null then
    update public.merchants set tax_number = coalesce(tax_number, nullif(trim(p_tax), '')) where id = v_id;
  end if;
  return v_id;
end $$;

-- Mileage amount for a claim. Tiered rates use the employee's year-to-date distance
-- (same vehicle type and unit, submitted or approved claims in the financial year).
create or replace function app.calculate_mileage(p_org uuid, p_employee uuid, p_rate_id uuid, p_distance numeric,
  p_date date, p_exclude_expense uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_rate public.mileage_rates; v_ytd numeric := 0; v_first numeric; v_second numeric; v_amount numeric;
begin
  select * into v_rate from public.mileage_rates where id = p_rate_id and organisation_id = p_org and is_active;
  if v_rate.id is null then raise exception 'Please choose a mileage rate' using errcode = 'P0001'; end if;
  if p_date < v_rate.valid_from or (v_rate.valid_to is not null and p_date > v_rate.valid_to) then
    raise exception 'The % rate is not valid on %', v_rate.name, to_char(p_date, 'DD/MM/YYYY') using errcode = 'P0001';
  end if;
  if p_distance is null or p_distance <= 0 then raise exception 'Please enter the distance' using errcode = 'P0001'; end if;
  if v_rate.threshold_units is not null then
    select coalesce(sum(md.distance), 0) into v_ytd
      from public.mileage_details md
      join public.expenses e on e.id = md.expense_id
     where e.organisation_id = p_org and e.employee_id = p_employee and e.status in ('submitted', 'approved')
       and e.id is distinct from p_exclude_expense
       and md.vehicle_type = v_rate.vehicle_type and md.unit = v_rate.unit
       and e.expense_date >= app.fy_start(p_org, p_date) and e.expense_date < (app.fy_start(p_org, p_date) + interval '1 year')::date;
    v_first := greatest(least(p_distance, v_rate.threshold_units - v_ytd), 0);
    v_second := p_distance - v_first;
  else
    v_first := p_distance; v_second := 0;
  end if;
  v_amount := v_first * v_rate.rate_minor + v_second * coalesce(v_rate.rate_after_threshold_minor, 0);
  return jsonb_build_object(
    'amount_minor', round(v_amount)::bigint, 'currency', v_rate.currency, 'rate_id', v_rate.id, 'rate_name', v_rate.name,
    'unit', v_rate.unit, 'vehicle_type', v_rate.vehicle_type, 'year_to_date_before', v_ytd,
    'tiers', jsonb_build_array(
       jsonb_build_object('units', v_first, 'rate_minor', v_rate.rate_minor),
       jsonb_build_object('units', v_second, 'rate_minor', coalesce(v_rate.rate_after_threshold_minor, 0))));
end $$;

-- -----------------------------------------------------------------------------
-- Flags: policies (module), core rules, currency, receipts, budgets
-- -----------------------------------------------------------------------------
create or replace function app.flag(p_source text, p_code text, p_severity text, p_message text,
  p_extra jsonb default '{}'::jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('source', p_source, 'code', p_code, 'severity', p_severity, 'message', p_message) || p_extra
$$;

create or replace function app.evaluate_flags(p_exp public.expenses, p_for_submit boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_flags jsonb := '[]'::jsonb;
  v_s public.organisation_settings;
  v_has_doc boolean;
  v_today date := app.org_today(p_exp.organisation_id);
  v_base bigint := p_exp.base_amount_minor;
  v_rule public.expense_policies;
  v_x record;
begin
  select * into v_s from public.organisation_settings where organisation_id = p_exp.organisation_id;
  v_has_doc := exists (select 1 from public.documents d where d.expense_id = p_exp.id and d.kind <> 'mileage_evidence')
            or exists (select 1 from public.documents d where d.expense_id = p_exp.id);

  -- Core rules (always on)
  if p_exp.expense_date is not null and p_exp.expense_date > v_today then
    v_flags := v_flags || app.flag('core', 'future_date', 'block', 'The expense date cannot be in the future.');
  end if;
  if p_exp.expense_type = 'standard' and not v_has_doc and coalesce(v_base, p_exp.amount_minor, 0) >= v_s.receipt_required_over_minor then
    v_flags := v_flags || app.flag('core', 'receipt_required', 'block', 'Attach a receipt or invoice.');
  end if;
  if v_s.submission_window_days is not null and p_exp.expense_date is not null
     and v_today - p_exp.expense_date > v_s.submission_window_days then
    v_flags := v_flags || app.flag('core', 'submission_window', 'block',
      format('Expenses must be submitted within %s days.', v_s.submission_window_days));
  end if;
  if p_exp.fx_source = 'employee' then
    v_flags := v_flags || app.flag('currency', 'employee_rate', 'warn', 'Exchange rate entered by the employee.');
  elsif p_exp.fx_rate_date is not null and p_exp.expense_date is not null and p_exp.expense_date - p_exp.fx_rate_date > 7 then
    v_flags := v_flags || app.flag('currency', 'stale_rate', 'warn',
      format('Exchange rate is from %s, more than 7 days before the expense.', to_char(p_exp.fx_rate_date, 'DD/MM/YYYY')));
  end if;

  -- Receipt total read by AI differs from the amount entered (shown to approvers).
  select (x.result ->> 'total_minor')::bigint as total, upper(x.result ->> 'currency') as cur into v_x
    from public.document_extractions x
   where x.expense_id = p_exp.id and x.status = 'succeeded' and (x.result ->> 'total_minor') ~ '^[0-9]+$'
   order by x.created_at desc limit 1;
  if v_x.total is not null and p_exp.amount_minor is not null and (v_x.cur is null or v_x.cur = p_exp.currency)
     and v_x.total <> p_exp.amount_minor then
    v_flags := v_flags || app.flag('receipt', 'amount_differs', 'warn', 'The amount entered differs from the receipt total.',
      jsonb_build_object('receipt_total_minor', v_x.total));
  end if;

  -- Company policies (optional module)
  if app.feature_enabled(p_exp.organisation_id, 'expense_policies') then
    for v_rule in
      select * from public.expense_policies p
       where p.organisation_id = p_exp.organisation_id and p.is_active
         and (p.category_id is null or p.category_id = p_exp.category_id)
         and (p.expense_type is null or p.expense_type = p_exp.expense_type)
    loop
      if v_rule.rule_type = 'max_amount' and v_base is not null and v_base > v_rule.threshold_minor then
        v_flags := v_flags || app.flag('policy', 'max_amount', v_rule.severity::text,
          v_rule.name || ': over the limit for this kind of expense.', jsonb_build_object('policy_id', v_rule.id, 'limit_minor', v_rule.threshold_minor));
      elsif v_rule.rule_type = 'receipt_required_over' and v_base is not null and v_base >= v_rule.threshold_minor and not v_has_doc then
        v_flags := v_flags || app.flag('policy', 'receipt_required', v_rule.severity::text,
          v_rule.name || ': a receipt is required.', jsonb_build_object('policy_id', v_rule.id));
      elsif v_rule.rule_type = 'max_age_days' and p_exp.expense_date is not null and v_today - p_exp.expense_date > v_rule.threshold_days then
        v_flags := v_flags || app.flag('policy', 'too_old', v_rule.severity::text,
          v_rule.name || format(': submit within %s days of the expense.', v_rule.threshold_days), jsonb_build_object('policy_id', v_rule.id));
      elsif v_rule.rule_type = 'justification_required_over' and v_base is not null and v_base > v_rule.threshold_minor
            and length(trim(coalesce(p_exp.justification, ''))) = 0 then
        v_flags := v_flags || app.flag('policy', 'justification_required', v_rule.severity::text,
          v_rule.name || ': please explain why this expense was necessary.', jsonb_build_object('policy_id', v_rule.id));
      elsif v_rule.rule_type = 'category_blocked' then
        v_flags := v_flags || app.flag('policy', 'category_blocked', v_rule.severity::text,
          v_rule.name || ': this category is restricted.', jsonb_build_object('policy_id', v_rule.id));
      end if;
    end loop;
  end if;
  return v_flags;
end $$;

-- Budgets that cover an expense (base currency, active, date within period, matching scope).
create or replace function app.matching_budgets(p_exp public.expenses) returns setof public.budgets
language sql stable security definer set search_path = '' as $$
  select b.* from public.budgets b
   where b.organisation_id = p_exp.organisation_id and b.is_active and b.currency = p_exp.base_currency
     and p_exp.expense_date between b.period_start and b.period_end
     and ((b.scope_type = 'organisation')
       or (b.scope_type = 'department' and b.scope_id = p_exp.department_id)
       or (b.scope_type = 'cost_centre' and b.scope_id = p_exp.cost_centre_id)
       or (b.scope_type = 'project' and b.scope_id = p_exp.project_id)
       or (b.scope_type = 'category' and b.scope_id = p_exp.category_id))
$$;

-- Committed spend against a budget: submitted + approved expenses (base currency) in scope.
create or replace function app.budget_committed(p_budget public.budgets, p_exclude uuid default null) returns bigint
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

create or replace function app.evaluate_budgets(p_exp public.expenses) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_flags jsonb := '[]'::jsonb; b public.budgets; v_committed bigint; v_after bigint;
begin
  if not app.feature_enabled(p_exp.organisation_id, 'budgets') or p_exp.base_amount_minor is null then
    return v_flags;
  end if;
  for b in select * from app.matching_budgets(p_exp) loop
    v_committed := app.budget_committed(b, p_exp.id);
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

-- Fire threshold alerts (once per budget and threshold) after a submission.
create or replace function app.fire_budget_alerts(p_exp public.expenses) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.budgets; v_committed bigint; v_pct integer; v_inserted uuid; v_user uuid;
begin
  if not app.feature_enabled(p_exp.organisation_id, 'budgets') then return; end if;
  for b in select * from app.matching_budgets(p_exp) loop
    v_committed := app.budget_committed(b);
    foreach v_pct in array array[b.alert_threshold_pct::integer, 100] loop
      continue when v_committed * 100 < b.amount_minor * v_pct;
      v_inserted := null;
      insert into public.budget_alerts (organisation_id, budget_id, threshold_pct, committed_minor, triggered_by_expense)
      values (b.organisation_id, b.id, v_pct, v_committed, p_exp.id)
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
            format('Committed spend is %s%% of the budget.', round(v_committed * 100.0 / b.amount_minor)), '/budgets', null);
        end loop;
      end if;
    end loop;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Drafts
-- -----------------------------------------------------------------------------
create or replace function app.lock_expense(p_expense uuid) returns public.expenses
language plpgsql security definer set search_path = '' as $$
declare v public.expenses;
begin
  select * into v from public.expenses where id = p_expense and organisation_id = app.current_org() for update;
  if v.id is null then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  return v;
end $$;

-- Apply the best available exchange rate (or the employee's own rate when allowed).
create or replace function app.apply_fx(p_exp public.expenses, p_employee_rate numeric) returns public.expenses
language plpgsql stable security definer set search_path = '' as $$
declare v_fx record; v_allow boolean;
begin
  if p_exp.currency = p_exp.base_currency then
    p_exp.fx_rate := 1; p_exp.fx_rate_date := p_exp.expense_date; p_exp.fx_source := 'same_currency'; p_exp.fx_rate_id := null;
  else
    select allow_employee_fx_rates into v_allow from public.organisation_settings where organisation_id = p_exp.organisation_id;
    if p_employee_rate is not null then
      if not v_allow then
        raise exception 'Your company does not allow employees to enter exchange rates' using errcode = 'P0001';
      end if;
      if p_employee_rate <= 0 or p_employee_rate > 1000000 then
        raise exception 'Please enter a valid exchange rate' using errcode = 'P0001';
      end if;
      p_exp.fx_rate := round(p_employee_rate, 12); p_exp.fx_rate_date := p_exp.expense_date;
      p_exp.fx_source := 'employee'; p_exp.fx_rate_id := null;
    elsif p_exp.expense_date is not null then
      select * into v_fx from app.find_fx_rate(p_exp.organisation_id, p_exp.currency, p_exp.base_currency, p_exp.expense_date);
      p_exp.fx_rate := v_fx.rate; p_exp.fx_rate_date := v_fx.rate_date; p_exp.fx_source := v_fx.source; p_exp.fx_rate_id := v_fx.rate_id;
    else
      p_exp.fx_rate := null; p_exp.fx_rate_date := null; p_exp.fx_source := null; p_exp.fx_rate_id := null;
    end if;
  end if;
  p_exp.base_amount_minor := app.convert_minor(p_exp.amount_minor, p_exp.currency, p_exp.base_currency, p_exp.fx_rate);
  if p_exp.base_amount_minor = 0 then p_exp.base_amount_minor := null; end if;
  return p_exp;
end $$;

-- Create or update a draft (or an expense returned for changes) owned by the caller.
-- p_data keys: expense_type (create only), description, category_id, merchant_name, merchant_tax_number,
-- receipt_number, expense_date, currency, amount_minor, tax_minor, paid_with, department_id, cost_centre_id,
-- project_id, is_billable, justification, employee_fx_rate,
-- mileage {from_place, to_place, via, is_round_trip, distance (one way), rate_id, odometer_start, odometer_end}
create or replace function public.save_expense_draft(p_expense_id uuid, p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.memberships;
  v_e public.expenses;
  v_org uuid;
  v_base text;
  v_type public.expense_type;
  v_cat uuid := nullif(p_data ->> 'category_id', '')::uuid;
  v_dept uuid;
  v_cc uuid;
  v_proj uuid := nullif(p_data ->> 'project_id', '')::uuid;
  v_currency text;
  v_m jsonb := p_data -> 'mileage';
  v_calc jsonb;
  v_distance numeric;
  v_emp_rate numeric := nullif(p_data ->> 'employee_fx_rate', '')::numeric;
begin
  v_me := app.require_permission('expenses.create_own');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  select base_currency into v_base from public.organisation_settings where organisation_id = v_org;

  if p_expense_id is null then
    v_type := coalesce(nullif(p_data ->> 'expense_type', ''), 'standard')::public.expense_type;
    if v_type = 'mileage' then perform app.require_feature(v_org, 'mileage'); end if;
    perform app.audit_context('expense.draft_created');
    insert into public.expenses (organisation_id, employee_id, created_by, expense_type, currency, base_currency,
                                 department_id, cost_centre_id)
    values (v_org, auth.uid(), auth.uid(), v_type, v_base, v_base, v_me.department_id, v_me.cost_centre_id)
    returning * into v_e;
  else
    v_e := app.lock_expense(p_expense_id);
    if v_e.employee_id <> auth.uid() then
      raise exception 'You can only edit your own expenses' using errcode = '42501';
    end if;
    if v_e.status not in ('draft', 'changes_requested') then
      raise exception 'This expense can no longer be edited' using errcode = 'P0001';
    end if;
    v_type := v_e.expense_type;
    perform app.audit_context('expense.draft_updated');
  end if;

  v_dept := case when p_data ? 'department_id' then nullif(p_data ->> 'department_id', '')::uuid else v_e.department_id end;
  v_cc := case when p_data ? 'cost_centre_id' then nullif(p_data ->> 'cost_centre_id', '')::uuid else v_e.cost_centre_id end;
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

  v_e.description := left(coalesce(p_data ->> 'description', v_e.description, ''), 2000);
  v_e.category_id := v_cat;
  v_e.department_id := v_dept;
  v_e.cost_centre_id := v_cc;
  v_e.project_id := v_proj;
  v_e.is_billable := coalesce((p_data ->> 'is_billable')::boolean, false) and v_proj is not null;
  v_e.expense_date := nullif(p_data ->> 'expense_date', '')::date;
  v_e.justification := nullif(left(trim(coalesce(p_data ->> 'justification', '')), 2000), '');
  v_e.paid_with := coalesce(nullif(p_data ->> 'paid_with', ''), 'personal_funds')::public.paid_with;
  v_e.receipt_number := nullif(left(trim(coalesce(p_data ->> 'receipt_number', '')), 100), '');
  v_e.merchant_id := app.upsert_merchant(v_org, p_data ->> 'merchant_name', p_data ->> 'merchant_tax_number', auth.uid());
  v_e.merchant_name := nullif(left(trim(coalesce(p_data ->> 'merchant_name', '')), 200), '');
  v_e.tax_minor := nullif(p_data ->> 'tax_minor', '')::bigint;

  if v_type = 'mileage' then
    perform app.require_feature(v_org, 'mileage');
    if v_m is null or jsonb_typeof(v_m) <> 'object' then
      raise exception 'Please enter the journey details' using errcode = 'P0001';
    end if;
    v_distance := nullif(v_m ->> 'distance', '')::numeric;
    if v_distance is null or v_distance <= 0 then raise exception 'Please enter the distance' using errcode = 'P0001'; end if;
    if coalesce((v_m ->> 'is_round_trip')::boolean, false) then v_distance := v_distance * 2; end if;
    if v_e.expense_date is null then raise exception 'Please enter the date of the journey' using errcode = 'P0001'; end if;
    v_calc := app.calculate_mileage(v_org, auth.uid(), nullif(v_m ->> 'rate_id', '')::uuid, v_distance, v_e.expense_date, v_e.id);
    v_e.currency := v_calc ->> 'currency';
    v_e.amount_minor := nullif((v_calc ->> 'amount_minor')::bigint, 0);
    v_e.tax_minor := null;
    v_e.paid_with := 'personal_funds';
    if v_e.category_id is null then
      select id into v_e.category_id from public.expense_categories
       where organisation_id = v_org and is_active and lower(name) = 'mileage' limit 1;
    end if;
  else
    v_currency := upper(coalesce(nullif(p_data ->> 'currency', ''), v_base));
    if not exists (select 1 from public.currencies where code = v_currency and is_active) then
      raise exception 'Unsupported currency' using errcode = 'P0001';
    end if;
    if v_currency <> v_base and v_currency <> v_e.currency then
      perform app.require_feature(v_org, 'multi_currency');
    end if;
    v_e.currency := v_currency;
    v_e.amount_minor := nullif(p_data ->> 'amount_minor', '')::bigint;
    if v_e.amount_minor is not null and v_e.amount_minor <= 0 then
      raise exception 'The amount must be more than zero' using errcode = 'P0001';
    end if;
  end if;
  if v_e.tax_minor is not null and v_e.amount_minor is not null and v_e.tax_minor > v_e.amount_minor then
    raise exception 'Tax cannot be more than the total' using errcode = 'P0001';
  end if;

  v_e := app.apply_fx(v_e, case when v_type = 'standard' then v_emp_rate end);
  v_e.flags := app.evaluate_flags(v_e, false);

  update public.expenses set
    description = v_e.description, category_id = v_e.category_id, merchant_id = v_e.merchant_id,
    merchant_name = v_e.merchant_name, receipt_number = v_e.receipt_number, expense_date = v_e.expense_date,
    currency = v_e.currency, amount_minor = v_e.amount_minor, tax_minor = v_e.tax_minor,
    fx_rate = v_e.fx_rate, fx_rate_date = v_e.fx_rate_date, fx_source = v_e.fx_source, fx_rate_id = v_e.fx_rate_id,
    base_amount_minor = v_e.base_amount_minor, paid_with = v_e.paid_with, department_id = v_e.department_id,
    cost_centre_id = v_e.cost_centre_id, project_id = v_e.project_id, is_billable = v_e.is_billable,
    justification = v_e.justification, flags = v_e.flags,
    employee_confirmed_at = null   -- any edit requires fresh confirmation
   where id = v_e.id;

  if v_type = 'mileage' then
    insert into public.mileage_details (expense_id, organisation_id, from_place, to_place, via, is_round_trip, distance,
                                        unit, vehicle_type, rate_id, calculation, odometer_start, odometer_end)
    values (v_e.id, v_org, left(trim(v_m ->> 'from_place'), 200), left(trim(v_m ->> 'to_place'), 200),
            nullif(left(trim(coalesce(v_m ->> 'via', '')), 500), ''), coalesce((v_m ->> 'is_round_trip')::boolean, false),
            v_distance, v_calc ->> 'unit', v_calc ->> 'vehicle_type', (v_calc ->> 'rate_id')::uuid, v_calc,
            nullif(v_m ->> 'odometer_start', '')::integer, nullif(v_m ->> 'odometer_end', '')::integer)
    on conflict (expense_id) do update set from_place = excluded.from_place, to_place = excluded.to_place,
      via = excluded.via, is_round_trip = excluded.is_round_trip, distance = excluded.distance, unit = excluded.unit,
      vehicle_type = excluded.vehicle_type, rate_id = excluded.rate_id, calculation = excluded.calculation,
      odometer_start = excluded.odometer_start, odometer_end = excluded.odometer_end;
  end if;
  return v_e.id;
exception
  when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'Please check the values entered (dates, amounts and numbers)' using errcode = 'P0001';
  when check_violation then
    raise exception 'Please check the journey details and values entered' using errcode = 'P0001';
end $$;

create or replace function public.archive_draft(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_e public.expenses;
begin
  perform app.require_member();
  v_e := app.lock_expense(p_expense_id);
  if v_e.employee_id <> auth.uid() then raise exception 'You can only discard your own expenses' using errcode = '42501'; end if;
  if v_e.status not in ('draft', 'changes_requested') then
    raise exception 'Only drafts can be discarded' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.archived');
  update public.expenses set status = 'archived', archived_at = now() where id = v_e.id;
end $$;

-- -----------------------------------------------------------------------------
-- Documents and AI extraction records
-- -----------------------------------------------------------------------------
-- Pre-upload check for the signed-in user (called by the upload route before issuing a URL).
create or replace function public.assert_can_attach_document(p_expense_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_e public.expenses; v_max smallint;
begin
  perform app.require_permission('expenses.create_own');
  select * into v_e from public.expenses where id = p_expense_id and organisation_id = app.current_org();
  if v_e.id is null or v_e.employee_id <> auth.uid() then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  perform app.require_writable(v_e.organisation_id);
  if v_e.status not in ('draft', 'changes_requested') then
    raise exception 'Documents can only be added while the expense is being edited' using errcode = 'P0001';
  end if;
  if (select count(*) from public.documents where expense_id = v_e.id) >= 10 then
    raise exception 'A maximum of 10 documents can be attached' using errcode = 'P0001';
  end if;
  select max_upload_mb into v_max from public.organisation_settings where organisation_id = v_e.organisation_id;
  return jsonb_build_object('organisation_id', v_e.organisation_id, 'expense_id', v_e.id, 'max_upload_mb', v_max);
end $$;

-- Register an uploaded file AFTER the server has validated its content (magic bytes, size,
-- hash). Service role only: the actor and organisation are re-verified here.
create or replace function public.register_document(p_actor uuid, p_org uuid, p_expense_id uuid, p_storage_path text,
  p_filename text, p_mime text, p_size bigint, p_sha256 text, p_page_count integer, p_kind public.document_kind)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_e public.expenses; v_id uuid; v_max smallint;
begin
  select * into v_e from public.expenses where id = p_expense_id and organisation_id = p_org for update;
  if v_e.id is null or v_e.employee_id <> p_actor then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  if not app.user_has_permission(p_actor, p_org, 'expenses.create_own', 'aal2') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;
  if app.org_access_state(p_org) <> 'full' then raise exception 'Workspace is read-only' using errcode = 'P0001'; end if;
  if v_e.status not in ('draft', 'changes_requested') then
    raise exception 'Documents can only be added while the expense is being edited' using errcode = 'P0001';
  end if;
  select max_upload_mb into v_max from public.organisation_settings where organisation_id = p_org;
  if p_size > v_max::bigint * 1024 * 1024 then
    raise exception 'File is larger than the % MB limit', v_max using errcode = 'P0001';
  end if;
  if p_storage_path not like p_org::text || '/' || p_expense_id::text || '/%' or p_storage_path like '%..%' then
    raise exception 'Invalid storage path' using errcode = '42501';
  end if;
  if (select count(*) from public.documents where expense_id = v_e.id) >= 10 then
    raise exception 'A maximum of 10 documents can be attached' using errcode = 'P0001';
  end if;
  perform set_config('sanqo.actor', p_actor::text, true);
  perform app.audit_context('document.uploaded');
  insert into public.documents (organisation_id, expense_id, uploaded_by, storage_path, original_filename, mime_type,
                                size_bytes, sha256, page_count, kind)
  values (p_org, v_e.id, p_actor, p_storage_path, left(p_filename, 255), p_mime, p_size, lower(p_sha256), p_page_count,
          coalesce(p_kind, 'receipt'))
  returning id into v_id;
  update public.expenses set employee_confirmed_at = null where id = v_e.id;
  return v_id;
end $$;

-- A wrongly attached file may be removed only from a draft that has never been submitted.
-- Returns the storage path so the server can delete the object.
create or replace function public.delete_draft_document(p_document_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_d public.documents; v_e public.expenses;
begin
  perform app.require_permission('expenses.create_own');
  select * into v_d from public.documents where id = p_document_id and organisation_id = app.current_org();
  if v_d.id is null then raise exception 'Document not found' using errcode = 'P0002'; end if;
  v_e := app.lock_expense(v_d.expense_id);
  if v_e.employee_id <> auth.uid() then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if v_e.status <> 'draft' or v_e.current_round > 0 then
    raise exception 'Documents on submitted expenses are kept permanently' using errcode = 'P0001';
  end if;
  perform app.audit_context('document.removed_from_draft');
  delete from public.document_extractions where document_id = v_d.id;
  perform set_config('sanqo.retention_purge', 'on', true);
  delete from public.documents where id = v_d.id;
  perform set_config('sanqo.retention_purge', '', true);
  return v_d.storage_path;
end $$;

-- Service role: record an AI extraction outcome after the server-side call.
create or replace function public.record_extraction(p_actor uuid, p_org uuid, p_document_id uuid,
  p_status public.extraction_status, p_provider text, p_model text, p_result jsonb, p_error text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_d public.documents; v_id uuid;
begin
  select * into v_d from public.documents where id = p_document_id and organisation_id = p_org;
  if v_d.id is null or not exists (select 1 from public.expenses where id = v_d.expense_id and employee_id = p_actor) then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  perform set_config('sanqo.actor', p_actor::text, true);
  insert into public.document_extractions (organisation_id, document_id, expense_id, status, provider, model, result,
                                           error_message, requested_by)
  values (p_org, v_d.id, v_d.expense_id, p_status, left(p_provider, 60), left(p_model, 120), p_result,
          left(p_error, 1000), p_actor)
  returning id into v_id;
  return v_id;
end $$;

-- Service role: consume one AI extraction from the organisation's monthly allowance.
create or replace function public.consume_ai_quota(p_actor uuid, p_org uuid) returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not app.user_has_permission(p_actor, p_org, 'expenses.create_own', 'aal2') then
    raise exception 'Permission denied' using errcode = '42501';
  end if;
  if app.org_access_state(p_org) <> 'full' then raise exception 'Workspace is read-only' using errcode = 'P0001'; end if;
  perform app.require_feature(p_org, 'ai_receipt_scanning');
  return app.consume_quota(p_org, 'ai_extractions', app.plan_limit(p_org, 'ai_extractions_per_month'));
end $$;

create or replace function public.mark_extraction_applied(p_extraction_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_member();
  update public.document_extractions set applied_at = now()
   where id = p_extraction_id and requested_by = auth.uid() and organisation_id = app.current_org() and applied_at is null;
end $$;

-- -----------------------------------------------------------------------------
-- Duplicates
-- -----------------------------------------------------------------------------
create or replace function app.find_duplicates(p_expense uuid)
returns table (matched_expense_id uuid, reason public.duplicate_reason)
language sql stable security definer set search_path = '' as $$
  with me as (
    select e.*, s.duplicate_date_window_days as win
      from public.expenses e join public.organisation_settings s on s.organisation_id = e.organisation_id
     where e.id = p_expense
  ),
  others as (
    select o.* from public.expenses o, me
     where o.organisation_id = me.organisation_id and o.id <> me.id and o.submitted_at is not null
       and o.status <> 'archived'
  )
  select distinct o.id, 'same_document_hash'::public.duplicate_reason
    from me
    join public.documents md on md.expense_id = me.id
    join public.documents od on od.organisation_id = me.organisation_id and od.sha256 = md.sha256 and od.expense_id <> me.id
    join others o on o.id = od.expense_id
  union
  select distinct o.id, 'same_merchant_receipt_number'::public.duplicate_reason
    from me join others o on o.normalised_receipt_number = me.normalised_receipt_number
     and coalesce(o.merchant_id::text, lower(o.merchant_name)) = coalesce(me.merchant_id::text, lower(me.merchant_name))
   where me.normalised_receipt_number is not null
  union
  select distinct o.id, 'same_merchant_date_amount'::public.duplicate_reason
    from me join others o on o.amount_minor = me.amount_minor and o.currency = me.currency
     and abs(o.expense_date - me.expense_date) <= me.win
     and coalesce(o.merchant_id::text, lower(o.merchant_name)) = coalesce(me.merchant_id::text, lower(me.merchant_name))
   where me.amount_minor is not null and me.expense_date is not null
     and (me.merchant_id is not null or me.merchant_name is not null)
$$;

create or replace function app.detect_duplicates(p_expense uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  insert into public.duplicate_flags (organisation_id, expense_id, matched_expense_id, reason)
  select e.organisation_id, p_expense, d.matched_expense_id, d.reason
    from app.find_duplicates(p_expense) d join public.expenses e on e.id = p_expense
  on conflict (expense_id, matched_expense_id, reason) do nothing;
  get diagnostics v_count = row_count;
  update public.expenses e set has_open_duplicate_flag = exists (
    select 1 from public.duplicate_flags f where f.expense_id = e.id and f.status = 'open')
   where e.id = p_expense;
  return v_count;
end $$;

-- Warning shown to the employee before submission. Employees only learn the reason (and the
-- reference when the match is their own expense); reviewers see full detail.
create or replace function public.check_expense_duplicates(p_expense_id uuid)
returns table (reason public.duplicate_reason, matched_reference text, matched_is_own boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_reviewer boolean;
begin
  perform app.require_member();
  if not app.can_view_expense(p_expense_id) then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  v_reviewer := app.has_permission('duplicates.review');
  return query
    select d.reason, case when v_reviewer or o.employee_id = auth.uid() then o.reference end, o.employee_id = auth.uid()
      from app.find_duplicates(p_expense_id) d join public.expenses o on o.id = d.matched_expense_id;
end $$;

create or replace function public.review_duplicate(p_flag_id uuid, p_status public.duplicate_review_status, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_f public.duplicate_flags;
begin
  perform app.require_permission('duplicates.review');
  select * into v_f from public.duplicate_flags where id = p_flag_id and organisation_id = app.current_org() for update;
  if v_f.id is null or not app.can_view_expense(v_f.expense_id) then
    raise exception 'Flag not found' using errcode = 'P0002';
  end if;
  if p_status = 'open' then raise exception 'Choose a review outcome' using errcode = 'P0001'; end if;
  perform app.audit_context('duplicate.reviewed', p_note);
  update public.duplicate_flags set status = p_status, reviewed_by = auth.uid(), reviewed_at = now(),
         review_note = nullif(left(trim(coalesce(p_note, '')), 1000), '') where id = v_f.id;
  update public.expenses e set has_open_duplicate_flag = exists (
    select 1 from public.duplicate_flags f where f.expense_id = e.id and f.status = 'open') where e.id = v_f.expense_id;
end $$;

-- -----------------------------------------------------------------------------
-- Approval routing
-- -----------------------------------------------------------------------------
create or replace function app.select_workflow(p_exp public.expenses) returns uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.approval_workflows w
   where w.organisation_id = p_exp.organisation_id and w.is_active
     and (w.is_default or (
          app.feature_enabled(p_exp.organisation_id, 'advanced_approvals')
      and (w.min_amount_minor is null or p_exp.base_amount_minor >= w.min_amount_minor)
      and (w.max_amount_minor is null or p_exp.base_amount_minor < w.max_amount_minor)
      and (cardinality(w.category_ids) = 0 or p_exp.category_id = any (w.category_ids))
      and (cardinality(w.department_ids) = 0 or p_exp.department_id = any (w.department_ids))
      and (w.expense_type is null or w.expense_type = p_exp.expense_type)))
   order by w.is_default, w.priority, w.created_at
   limit 1
$$;

-- Active members of the organisation able to approve (excluding someone).
create or replace function app.approvers_with_role(p_org uuid, p_role_code text, p_exclude uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct m.user_id), '{}') from public.memberships m
    join public.member_roles mr on mr.user_id = m.user_id and mr.organisation_id = m.organisation_id
    join public.roles r on r.id = mr.role_id and r.code = p_role_code and (r.organisation_id is null or r.organisation_id = p_org)
   where m.organisation_id = p_org and m.status = 'active' and m.user_id <> p_exclude
     and app.user_has_permission(m.user_id, p_org, 'expenses.approve', 'aal2')
$$;

create or replace function app.resolve_step_approvers(p_step public.approval_steps, p_exp public.expenses,
  out eligible uuid[], out escalated boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_candidate uuid;
begin
  escalated := false;
  if p_step.approver_type = 'manager' then
    select manager_user_id into v_candidate from public.memberships
     where organisation_id = p_exp.organisation_id and user_id = p_exp.employee_id;
    eligible := array_remove(array[v_candidate], null);
  elsif p_step.approver_type = 'user' then
    eligible := array[p_step.approver_user_id];
  elsif p_step.approver_type = 'cost_centre_owner' then
    select owner_user_id into v_candidate from public.cost_centres where id = p_exp.cost_centre_id;
    eligible := array_remove(array[v_candidate], null);
  else
    eligible := app.approvers_with_role(p_exp.organisation_id, p_step.role_code, p_exp.employee_id);
  end if;
  -- Keep only active members who can approve; never the submitter.
  eligible := coalesce((select array_agg(u) from unnest(eligible) u
                         where u <> p_exp.employee_id
                           and app.user_has_permission(u, p_exp.organisation_id, 'expenses.approve', 'aal2')), '{}');
  if cardinality(eligible) = 0 then
    escalated := true;
    eligible := app.approvers_with_role(p_exp.organisation_id, 'finance_admin', p_exp.employee_id)
             || app.approvers_with_role(p_exp.organisation_id, 'company_admin', p_exp.employee_id);
    eligible := coalesce((select array_agg(distinct u) from unnest(eligible) u), '{}');
  end if;
  if cardinality(eligible) = 0 then
    raise exception 'Nobody else in your company can approve this expense yet. Ask your administrator to add an approver.'
      using errcode = 'P0001';
  end if;
end $$;

create or replace function app.open_step(p_step_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_step public.approval_steps; v_exp public.expenses; v_res record; v_user uuid; v_name text;
begin
  select * into v_step from public.approval_steps where id = p_step_id for update;
  select * into v_exp from public.expenses where id = v_step.expense_id;
  select * into v_res from app.resolve_step_approvers(v_step, v_exp);
  update public.approval_steps set status = 'open', opened_at = now(), eligible_user_ids = v_res.eligible,
         escalated = v_res.escalated where id = v_step.id;
  select full_name into v_name from public.profiles where id = v_exp.employee_id;
  foreach v_user in array v_res.eligible loop
    perform app.notify(v_exp.organisation_id, v_user, 'approval.requested',
      'Approval needed: ' || v_exp.reference,
      coalesce(nullif(v_name, ''), 'A colleague') || ' submitted ' || v_exp.reference || ' for approval (' || v_step.name || ').',
      '/expenses/' || v_exp.id, v_exp.id);
  end loop;
  -- Also tell active delegates of the eligible approvers.
  for v_user in
    select distinct d.delegate_user_id from public.approval_delegations d
     where d.organisation_id = v_exp.organisation_id and d.delegator_user_id = any (v_res.eligible)
       and d.revoked_at is null and now() >= d.starts_at and now() < d.ends_at
       and d.delegate_user_id <> v_exp.employee_id and not (d.delegate_user_id = any (v_res.eligible))
       and app.feature_enabled(v_exp.organisation_id, 'advanced_approvals')
  loop
    perform app.notify(v_exp.organisation_id, v_user, 'approval.requested', 'Approval needed (delegated): ' || v_exp.reference,
      'You can approve ' || v_exp.reference || ' on behalf of a colleague.', '/expenses/' || v_exp.id, v_exp.id);
  end loop;
end $$;

-- Create the approval steps for a submission round and open the first one.
create or replace function app.start_approval(p_exp public.expenses, p_round smallint) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_wf uuid; v_advanced boolean := app.feature_enabled(p_exp.organisation_id, 'advanced_approvals');
        v_count integer; v_first uuid; v_extra boolean;
begin
  v_wf := app.select_workflow(p_exp);
  if v_wf is not null then
    insert into public.approval_steps (organisation_id, expense_id, round, step_order, name, source, workflow_id,
                                       approver_type, role_code, approver_user_id, required_approvals)
    select p_exp.organisation_id, p_exp.id, p_round, s.step_order, s.name, 'workflow', s.workflow_id, s.approver_type,
           s.role_code, s.approver_user_id, case when v_advanced then s.required_approvals else 1 end
      from public.approval_workflow_steps s
     where s.workflow_id = v_wf
       and (v_advanced or s.step_order = (select min(step_order) from public.approval_workflow_steps where workflow_id = v_wf));
  end if;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    insert into public.approval_steps (organisation_id, expense_id, round, step_order, name, source, approver_type)
    values (p_exp.organisation_id, p_exp.id, p_round, 1, 'Line manager', 'default', 'manager');
    v_count := 1;
  end if;
  -- Budget rule "extra approval": add a Finance step at the end.
  v_extra := exists (select 1 from jsonb_array_elements(p_exp.flags) f
                      where f ->> 'source' = 'budget' and f ->> 'action' = 'extra_approval');
  if v_extra then
    insert into public.approval_steps (organisation_id, expense_id, round, step_order, name, source, approver_type, role_code)
    select p_exp.organisation_id, p_exp.id, p_round, coalesce(max(step_order), 0) + 1, 'Finance (over budget)', 'budget', 'role', 'finance_admin'
      from public.approval_steps where expense_id = p_exp.id and round = p_round;
    v_count := v_count + 1;
  end if;
  select id into v_first from public.approval_steps where expense_id = p_exp.id and round = p_round order by step_order limit 1;
  perform app.open_step(v_first);
  return v_count;
end $$;

-- -----------------------------------------------------------------------------
-- Submission
-- -----------------------------------------------------------------------------
create or replace function public.submit_expense(p_expense_id uuid, p_confirmed boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.memberships;
  v_e public.expenses;
  v_md public.mileage_details;
  v_calc jsonb;
  v_flags jsonb;
  v_block jsonb;
  v_round smallint;
  v_dupes integer;
  v_steps integer;
  v_emp_rate numeric;
begin
  v_me := app.require_permission('expenses.create_own');
  perform app.require_writable(v_me.organisation_id);
  v_e := app.lock_expense(p_expense_id);
  if v_e.employee_id <> auth.uid() then raise exception 'You can only submit your own expenses' using errcode = '42501'; end if;
  if v_e.status not in ('draft', 'changes_requested') then
    raise exception 'This expense has already been submitted' using errcode = 'P0001';
  end if;
  if not coalesce(p_confirmed, false) then
    raise exception 'Please confirm the details are correct before submitting' using errcode = 'P0001';
  end if;
  if length(trim(v_e.description)) = 0 then raise exception 'Please describe what the expense was for' using errcode = 'P0001'; end if;
  if v_e.expense_date is null then raise exception 'Please enter the date' using errcode = 'P0001'; end if;
  if v_e.category_id is null or not exists (select 1 from public.expense_categories where id = v_e.category_id and is_active) then
    raise exception 'Please choose a category' using errcode = 'P0001';
  end if;
  if v_e.project_id is not null then perform app.require_feature(v_e.organisation_id, 'projects'); end if;
  if v_e.currency <> v_e.base_currency then perform app.require_feature(v_e.organisation_id, 'multi_currency'); end if;

  -- Mileage: recalculate authoritatively under a per-employee lock (year-to-date tiers).
  if v_e.expense_type = 'mileage' then
    perform app.require_feature(v_e.organisation_id, 'mileage');
    perform pg_advisory_xact_lock(hashtextextended('sanqo-mileage:' || v_e.organisation_id || ':' || v_e.employee_id, 0));
    select * into v_md from public.mileage_details where expense_id = v_e.id;
    if v_md.expense_id is null then raise exception 'Please enter the journey details' using errcode = 'P0001'; end if;
    v_calc := app.calculate_mileage(v_e.organisation_id, v_e.employee_id, v_md.rate_id, v_md.distance, v_e.expense_date, v_e.id);
    v_e.amount_minor := nullif((v_calc ->> 'amount_minor')::bigint, 0);
    v_e.currency := v_calc ->> 'currency';
    update public.mileage_details set calculation = v_calc where expense_id = v_e.id;
  end if;
  if v_e.amount_minor is null or v_e.amount_minor <= 0 then raise exception 'Please enter the amount' using errcode = 'P0001'; end if;

  -- Freeze the exchange rate and base amount for this submission.
  v_emp_rate := case when v_e.fx_source = 'employee' then v_e.fx_rate end;
  v_e := app.apply_fx(v_e, v_emp_rate);
  if v_e.fx_rate is null or v_e.base_amount_minor is null then
    raise exception 'No exchange rate is available for % on %. Ask Finance to add one%.', v_e.currency,
      to_char(v_e.expense_date, 'DD/MM/YYYY'),
      case when (select allow_employee_fx_rates from public.organisation_settings where organisation_id = v_e.organisation_id)
           then ', or enter the rate from your statement' else '' end
      using errcode = 'P0001';
  end if;

  v_flags := app.evaluate_flags(v_e, true) || app.evaluate_budgets(v_e);
  select jsonb_agg(f) into v_block from jsonb_array_elements(v_flags) f where f ->> 'severity' = 'block';
  if v_block is not null then
    raise exception '%', (select string_agg(f ->> 'message', ' ') from jsonb_array_elements(v_block) f)
      using errcode = 'P0001';
  end if;

  v_round := v_e.current_round + 1;
  perform app.audit_context('expense.submitted');
  update public.expenses set
    amount_minor = v_e.amount_minor, currency = v_e.currency, fx_rate = v_e.fx_rate, fx_rate_date = v_e.fx_rate_date,
    fx_source = v_e.fx_source, fx_rate_id = v_e.fx_rate_id, base_amount_minor = v_e.base_amount_minor, flags = v_flags,
    employee_confirmed_at = now(), status = 'submitted', submitted_at = now(), decided_at = null, current_round = v_round
   where id = v_e.id
   returning * into v_e;

  v_dupes := app.detect_duplicates(v_e.id);
  if v_dupes > 0 then
    update public.expenses set flags = flags || app.flag('duplicate', 'possible_duplicate', 'warn',
      'Possible duplicate of another expense.') where id = v_e.id returning * into v_e;
  end if;
  v_steps := app.start_approval(v_e, v_round);
  perform app.fire_budget_alerts(v_e);
  return jsonb_build_object('reference', v_e.reference, 'round', v_round, 'possible_duplicates', v_dupes,
                            'steps', v_steps, 'flags', v_e.flags);
end $$;

-- Withdraw a submitted expense before anyone has decided on this round.
create or replace function public.withdraw_expense(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_e public.expenses;
begin
  perform app.require_member();
  v_e := app.lock_expense(p_expense_id);
  if v_e.employee_id <> auth.uid() then raise exception 'You can only withdraw your own expenses' using errcode = '42501'; end if;
  if v_e.status <> 'submitted' then raise exception 'Only expenses awaiting approval can be withdrawn' using errcode = 'P0001'; end if;
  if exists (select 1 from public.approval_decisions where expense_id = v_e.id and round = v_e.current_round) then
    raise exception 'An approver has already acted on this expense' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.withdrawn');
  update public.approval_steps set status = 'cancelled', completed_at = now()
   where expense_id = v_e.id and round = v_e.current_round and status in ('waiting', 'open');
  update public.expenses set status = 'draft', employee_confirmed_at = null where id = v_e.id;
end $$;

-- -----------------------------------------------------------------------------
-- Decisions
-- -----------------------------------------------------------------------------
create or replace function public.decide_expense(p_expense_id uuid, p_decision public.approval_decision, p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.memberships;
  v_e public.expenses;
  v_step public.approval_steps;
  v_behalf uuid := null;
  v_count integer;
  v_next uuid;
  v_status public.expense_status;
begin
  v_me := app.require_permission('expenses.approve');
  perform app.require_writable(v_me.organisation_id);
  -- Do not reveal that an expense exists to people who cannot see it.
  if not app.can_view_expense(p_expense_id) then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  v_e := app.lock_expense(p_expense_id);
  if v_e.status <> 'submitted' then raise exception 'This expense is not awaiting approval' using errcode = 'P0001'; end if;
  if v_e.employee_id = auth.uid() then raise exception 'You cannot approve your own expense' using errcode = '42501'; end if;
  select * into v_step from public.approval_steps
   where expense_id = v_e.id and round = v_e.current_round and status = 'open' order by step_order limit 1 for update;
  if v_step.id is null then raise exception 'There is no open approval step' using errcode = 'P0001'; end if;
  if not (auth.uid() = any (v_step.eligible_user_ids)) then
    -- Acting for an eligible approver through an active delegation?
    select d.delegator_user_id into v_behalf from public.approval_delegations d
     where d.organisation_id = v_e.organisation_id and d.delegate_user_id = auth.uid()
       and d.delegator_user_id = any (v_step.eligible_user_ids) and d.delegator_user_id <> v_e.employee_id
       and d.revoked_at is null and now() >= d.starts_at and now() < d.ends_at
     order by d.created_at limit 1;
    if v_behalf is null or not app.feature_enabled(v_e.organisation_id, 'advanced_approvals') then
      raise exception 'You are not an approver for this step' using errcode = '42501';
    end if;
  end if;
  if p_decision <> 'approved' and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'Please give a reason' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.approval_decisions where step_id = v_step.id
              and (decided_by = auth.uid() or (v_behalf is not null and on_behalf_of = v_behalf))) then
    raise exception 'You have already decided on this step' using errcode = 'P0001';
  end if;

  perform app.audit_context('expense.' || p_decision::text, p_comment);
  insert into public.approval_decisions (organisation_id, expense_id, step_id, round, decided_by, on_behalf_of, decision, comment)
  values (v_e.organisation_id, v_e.id, v_step.id, v_e.current_round, auth.uid(), v_behalf, p_decision,
          nullif(left(trim(coalesce(p_comment, '')), 2000), ''));

  if p_decision = 'approved' then
    select count(*) into v_count from public.approval_decisions where step_id = v_step.id and decision = 'approved';
    if v_count < v_step.required_approvals then
      return jsonb_build_object('status', 'submitted', 'step', v_step.name, 'approvals', v_count,
                                'required', v_step.required_approvals);
    end if;
    update public.approval_steps set status = 'approved', completed_at = now() where id = v_step.id;
    select id into v_next from public.approval_steps
     where expense_id = v_e.id and round = v_e.current_round and status = 'waiting' order by step_order limit 1;
    if v_next is not null then
      perform app.open_step(v_next);
      return jsonb_build_object('status', 'submitted', 'next_step', (select name from public.approval_steps where id = v_next));
    end if;
    v_status := 'approved';
    update public.expenses set status = 'approved', approved_at = now(), decided_at = now(),
           reimbursement_status = case when paid_with = 'personal_funds' then 'unpaid' else 'not_applicable' end::public.reimbursement_status
     where id = v_e.id;
    perform app.notify(v_e.organisation_id, v_e.employee_id, 'expense.approved', v_e.reference || ' approved',
      'Your expense ' || v_e.reference || ' has been approved.', '/expenses/' || v_e.id, v_e.id);
    if v_e.paid_with = 'personal_funds' and app.feature_enabled(v_e.organisation_id, 'reimbursements') then
      perform app.notify_permission_holders(v_e.organisation_id, 'reimbursements.manage', 'reimbursement.ready',
        v_e.reference || ' is ready to reimburse', 'An approved expense is waiting in the reimbursement queue.',
        '/reimbursements', v_e.id, v_e.employee_id);
    end if;
  else
    update public.approval_steps set status = p_decision::text::public.approval_step_status, completed_at = now() where id = v_step.id;
    update public.approval_steps set status = 'cancelled', completed_at = now()
     where expense_id = v_e.id and round = v_e.current_round and status = 'waiting';
    v_status := case when p_decision = 'rejected' then 'rejected' else 'changes_requested' end;
    update public.expenses set status = v_status, decided_at = now(), employee_confirmed_at = null,
           rejected_at = case when v_status = 'rejected' then now() else rejected_at end
     where id = v_e.id;
    perform app.notify(v_e.organisation_id, v_e.employee_id,
      case when v_status = 'rejected' then 'expense.rejected' else 'expense.changes_requested' end,
      v_e.reference || case when v_status = 'rejected' then ' was not approved' else ' needs changes' end,
      trim(p_comment), '/expenses/' || v_e.id, v_e.id);
  end if;
  return jsonb_build_object('status', v_status);
end $$;

-- Finance can reopen an approved expense that has not been scheduled for payment.
create or replace function public.reopen_expense(p_expense_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_e public.expenses;
begin
  v_me := app.require_permission('expenses.reopen');
  perform app.require_writable(v_me.organisation_id);
  v_e := app.lock_expense(p_expense_id);
  if v_e.employee_id = auth.uid() then raise exception 'You cannot reopen your own expense' using errcode = '42501'; end if;
  if v_e.status <> 'approved' or v_e.reimbursement_status not in ('unpaid', 'not_applicable') then
    raise exception 'Only approved expenses that are not in a payment batch can be reopened' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Please give a reason' using errcode = 'P0001'; end if;
  perform app.audit_context('expense.reopened', p_reason);
  update public.expenses set status = 'changes_requested', reimbursement_status = 'not_applicable', approved_at = null,
         employee_confirmed_at = null, decided_at = now()
   where id = v_e.id;
  perform app.notify(v_e.organisation_id, v_e.employee_id, 'expense.changes_requested', v_e.reference || ' needs changes',
    trim(p_reason), '/expenses/' || v_e.id, v_e.id);
end $$;

-- -----------------------------------------------------------------------------
-- Comments (append-only)
-- -----------------------------------------------------------------------------
create or replace function public.add_expense_comment(p_expense_id uuid, p_body text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_e public.expenses; v_id uuid; v_body text := trim(coalesce(p_body, ''));
        v_user uuid; v_name text;
begin
  v_me := app.require_member();
  perform app.require_writable(v_me.organisation_id);
  if not app.can_view_expense(p_expense_id) then raise exception 'Expense not found' using errcode = 'P0002'; end if;
  select * into v_e from public.expenses where id = p_expense_id;
  if v_e.status = 'draft' and v_e.current_round = 0 then
    raise exception 'Comments can be added once the expense has been submitted' using errcode = 'P0001';
  end if;
  if length(v_body) not between 1 and 2000 then
    raise exception 'Comments must be between 1 and 2,000 characters' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.comment_added');
  insert into public.expense_comments (organisation_id, expense_id, author_id, body)
  values (v_e.organisation_id, v_e.id, auth.uid(), v_body) returning id into v_id;
  select full_name into v_name from public.profiles where id = auth.uid();
  -- Notify the employee and everyone involved in approving the current round (except the author).
  for v_user in
    select distinct u from (
      select v_e.employee_id as u
      union select unnest(s.eligible_user_ids) from public.approval_steps s
             where s.expense_id = v_e.id and s.round = v_e.current_round and s.status in ('open', 'approved')
      union select d.decided_by from public.approval_decisions d where d.expense_id = v_e.id) x
     where u is not null and u <> auth.uid()
  loop
    perform app.notify(v_e.organisation_id, v_user, 'expense.comment', 'New comment on ' || v_e.reference,
      coalesce(nullif(v_name, ''), 'Someone') || ': ' || left(v_body, 200), '/expenses/' || v_e.id, v_e.id);
  end loop;
  return v_id;
end $$;
