-- =============================================================================
-- Sanqo Expense — 0007 Reimbursements, budgets, policies, workflows, mileage rates,
-- exchange rates and reporting.
-- Language: PostgreSQL (plpgsql/sql)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Reimbursements. Sanqo never moves money: "paid" records a confirmation, entered by
-- Finance, that the payment was made outside Sanqo (with date and bank reference).
-- -----------------------------------------------------------------------------
create or replace function app.recalculate_batch(p_batch uuid) returns void
language sql security definer set search_path = '' as $$
  update public.reimbursement_batches b set
    total_minor = coalesce((select sum(i.amount_minor) from public.reimbursement_items i where i.batch_id = b.id and i.is_active), 0),
    item_count = (select count(*) from public.reimbursement_items i where i.batch_id = b.id and i.is_active)
   where b.id = p_batch;
$$;

create or replace function public.create_reimbursement_batch(p_expense_ids uuid[], p_notes text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_base text; v_seq bigint; v_batch uuid; v_e public.expenses; v_id uuid;
begin
  v_me := app.require_permission('reimbursements.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'reimbursements');
  if coalesce(cardinality(p_expense_ids), 0) = 0 then
    raise exception 'Choose at least one expense' using errcode = 'P0001';
  end if;
  if cardinality(p_expense_ids) > 500 then raise exception 'A batch can contain up to 500 expenses' using errcode = 'P0001'; end if;
  select base_currency into v_base from public.organisation_settings where organisation_id = v_org;
  update app.org_counters set batch_seq = batch_seq + 1 where organisation_id = v_org returning batch_seq into v_seq;
  perform app.audit_context('reimbursement.batch_created');
  insert into public.reimbursement_batches (organisation_id, reference, currency, notes, created_by)
  values (v_org, 'PAY-' || lpad(v_seq::text, 5, '0'), v_base, nullif(trim(p_notes), ''), auth.uid())
  returning id into v_batch;
  foreach v_id in array p_expense_ids loop
    select * into v_e from public.expenses where id = v_id and organisation_id = v_org for update;
    if v_e.id is null then raise exception 'Expense not found' using errcode = 'P0002'; end if;
    if v_e.status <> 'approved' or v_e.reimbursement_status <> 'unpaid' then
      raise exception '% is not awaiting reimbursement', v_e.reference using errcode = 'P0001';
    end if;
    if v_e.employee_id = auth.uid() then
      raise exception 'You cannot add your own expense (%) to a payment batch', v_e.reference using errcode = '42501';
    end if;
    insert into public.reimbursement_items (organisation_id, batch_id, expense_id, employee_id, amount_minor)
    values (v_org, v_batch, v_e.id, v_e.employee_id, v_e.base_amount_minor);
    update public.expenses set reimbursement_status = 'scheduled' where id = v_e.id;
  end loop;
  perform app.recalculate_batch(v_batch);
  return v_batch;
end $$;

create or replace function app.lock_batch(p_batch uuid, p_status public.batch_status) returns public.reimbursement_batches
language plpgsql security definer set search_path = '' as $$
declare v public.reimbursement_batches;
begin
  select * into v from public.reimbursement_batches where id = p_batch and organisation_id = app.current_org() for update;
  if v.id is null then raise exception 'Batch not found' using errcode = 'P0002'; end if;
  if v.status <> p_status then raise exception 'This batch is %', v.status using errcode = 'P0001'; end if;
  return v;
end $$;

create or replace function public.remove_batch_item(p_batch_id uuid, p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_b public.reimbursement_batches;
begin
  v_me := app.require_permission('reimbursements.manage');
  perform app.require_writable(v_me.organisation_id);
  v_b := app.lock_batch(p_batch_id, 'open');
  perform app.audit_context('reimbursement.item_removed');
  update public.reimbursement_items set is_active = false where batch_id = v_b.id and expense_id = p_expense_id and is_active;
  if not found then raise exception 'Expense is not in this batch' using errcode = 'P0002'; end if;
  update public.expenses set reimbursement_status = 'unpaid' where id = p_expense_id;
  perform app.recalculate_batch(v_b.id);
end $$;

create or replace function public.mark_batch_exported(p_batch_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_permission('reimbursements.manage');
  perform app.audit_context('reimbursement.batch_exported');
  update public.reimbursement_batches set exported_at = now()
   where id = p_batch_id and organisation_id = app.current_org();
end $$;

create or replace function public.mark_batch_paid(p_batch_id uuid, p_paid_on date, p_method text, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_b public.reimbursement_batches; r record;
begin
  v_me := app.require_permission('reimbursements.manage');
  perform app.require_writable(v_me.organisation_id);
  v_b := app.lock_batch(p_batch_id, 'open');
  if v_b.item_count = 0 then raise exception 'The batch is empty' using errcode = 'P0001'; end if;
  if p_paid_on is null or p_paid_on > app.org_today(v_b.organisation_id) then
    raise exception 'Enter the date the payment was made (not in the future)' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reference, ''))) < 2 then
    raise exception 'Enter the bank or payment reference' using errcode = 'P0001';
  end if;
  perform app.audit_context('reimbursement.batch_paid');
  update public.reimbursement_batches set status = 'paid', paid_on = p_paid_on,
         payment_method = nullif(left(trim(coalesce(p_method, '')), 60), ''), payment_reference = left(trim(p_reference), 120),
         marked_paid_by = auth.uid(), marked_paid_at = now()
   where id = v_b.id;
  for r in select i.expense_id, i.employee_id, i.amount_minor, e.reference
             from public.reimbursement_items i join public.expenses e on e.id = i.expense_id
            where i.batch_id = v_b.id and i.is_active loop
    update public.expenses set reimbursement_status = 'paid', reimbursed_at = now() where id = r.expense_id;
    perform app.notify(v_b.organisation_id, r.employee_id, 'expense.reimbursed', r.reference || ' reimbursed',
      'Finance recorded your reimbursement as paid on ' || to_char(p_paid_on, 'DD/MM/YYYY') || ' (reference ' || trim(p_reference) || ').',
      '/expenses/' || r.expense_id, r.expense_id);
  end loop;
end $$;

create or replace function public.cancel_batch(p_batch_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_b public.reimbursement_batches;
begin
  v_me := app.require_permission('reimbursements.manage');
  v_b := app.lock_batch(p_batch_id, 'open');
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Please give a reason' using errcode = 'P0001'; end if;
  perform app.audit_context('reimbursement.batch_cancelled', p_reason);
  update public.expenses set reimbursement_status = 'unpaid'
   where id in (select expense_id from public.reimbursement_items where batch_id = v_b.id and is_active);
  update public.reimbursement_items set is_active = false where batch_id = v_b.id and is_active;
  update public.reimbursement_batches set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(),
         cancel_reason = trim(p_reason)
   where id = v_b.id;
end $$;

-- -----------------------------------------------------------------------------
-- Budgets
-- -----------------------------------------------------------------------------
create or replace function public.upsert_budget(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_id uuid; v_scope public.budget_scope; v_scope_id uuid; v_owner uuid;
begin
  v_me := app.require_permission('budgets.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'budgets');
  v_scope := (p ->> 'scope_type')::public.budget_scope;
  v_scope_id := case when v_scope = 'organisation' then null else nullif(p ->> 'scope_id', '')::uuid end;
  v_owner := nullif(p ->> 'owner_user_id', '')::uuid;
  if v_scope <> 'organisation' and v_scope_id is null then raise exception 'Choose what the budget covers' using errcode = 'P0001'; end if;
  if (v_scope = 'department' and not exists (select 1 from public.departments where id = v_scope_id and organisation_id = v_org))
     or (v_scope = 'cost_centre' and not exists (select 1 from public.cost_centres where id = v_scope_id and organisation_id = v_org))
     or (v_scope = 'project' and not exists (select 1 from public.projects where id = v_scope_id and organisation_id = v_org))
     or (v_scope = 'category' and not exists (select 1 from public.expense_categories where id = v_scope_id and organisation_id = v_org)) then
    raise exception 'Unknown budget scope' using errcode = 'P0001';
  end if;
  if v_owner is not null and not exists (select 1 from public.memberships where organisation_id = v_org and user_id = v_owner) then
    raise exception 'Unknown budget owner' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.budgets (organisation_id, name, scope_type, scope_id, period_start, period_end, currency, amount_minor,
                                alert_threshold_pct, over_budget_action, owner_user_id, is_active, created_by)
    values (v_org, trim(p ->> 'name'), v_scope, v_scope_id, (p ->> 'period_start')::date, (p ->> 'period_end')::date,
            (select base_currency from public.organisation_settings where organisation_id = v_org),
            (p ->> 'amount_minor')::bigint, coalesce((p ->> 'alert_threshold_pct')::smallint, 80),
            coalesce(nullif(p ->> 'over_budget_action', ''), 'warn')::public.budget_action, v_owner,
            coalesce((p ->> 'is_active')::boolean, true), auth.uid())
    returning id into v_id;
  else
    update public.budgets set name = trim(p ->> 'name'), scope_type = v_scope, scope_id = v_scope_id,
           period_start = (p ->> 'period_start')::date, period_end = (p ->> 'period_end')::date,
           amount_minor = (p ->> 'amount_minor')::bigint,
           alert_threshold_pct = coalesce((p ->> 'alert_threshold_pct')::smallint, alert_threshold_pct),
           over_budget_action = coalesce(nullif(p ->> 'over_budget_action', ''), over_budget_action::text)::public.budget_action,
           owner_user_id = v_owner, is_active = coalesce((p ->> 'is_active')::boolean, is_active)
     where id = p_id and organisation_id = v_org returning id into v_id;
    if v_id is null then raise exception 'Budget not found' using errcode = 'P0002'; end if;
    -- Thresholds can fire again after a budget is changed.
    delete from public.budget_alerts where budget_id = v_id;
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation then
    raise exception 'Please check the budget name, amount, period and threshold' using errcode = 'P0001';
end $$;

-- Spend against a budget, computed across all in-scope expenses (definer: budget viewers see
-- totals even for expenses they cannot open individually).
create or replace function app.budget_spend(p_budget public.budgets, out committed bigint, out approved bigint,
  out reimbursed bigint)
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(e.base_amount_minor), 0)::bigint,
         coalesce(sum(e.base_amount_minor) filter (where e.status = 'approved'), 0)::bigint,
         coalesce(sum(e.base_amount_minor) filter (where e.reimbursement_status = 'paid'), 0)::bigint
    from public.expenses e
   where e.organisation_id = p_budget.organisation_id and e.status in ('submitted', 'approved')
     and e.base_currency = p_budget.currency
     and e.expense_date between p_budget.period_start and p_budget.period_end
     and ((p_budget.scope_type = 'organisation')
       or (p_budget.scope_type = 'department' and e.department_id = p_budget.scope_id)
       or (p_budget.scope_type = 'cost_centre' and e.cost_centre_id = p_budget.scope_id)
       or (p_budget.scope_type = 'project' and e.project_id = p_budget.scope_id)
       or (p_budget.scope_type = 'category' and e.category_id = p_budget.scope_id))
$$;

-- Budget vs actual (security invoker: RLS decides which budgets the caller sees).
create or replace function public.budget_status() returns table (
  budget_id uuid, name text, scope_type public.budget_scope, scope_id uuid, scope_name text, period_start date,
  period_end date, currency char(3), amount_minor bigint, committed_minor bigint, approved_minor bigint,
  reimbursed_minor bigint, remaining_minor bigint, used_pct numeric, alert_threshold_pct smallint,
  over_budget_action public.budget_action, owner_user_id uuid, is_active boolean)
language sql stable security invoker set search_path = '' as $$
  select b.id, b.name, b.scope_type, b.scope_id,
         case b.scope_type when 'organisation' then 'Whole company'
           when 'department' then (select d.name from public.departments d where d.id = b.scope_id)
           when 'cost_centre' then (select c.code || ' · ' || c.name from public.cost_centres c where c.id = b.scope_id)
           when 'project' then (select p.code || ' · ' || p.name from public.projects p where p.id = b.scope_id)
           when 'category' then (select c.name from public.expense_categories c where c.id = b.scope_id) end,
         b.period_start, b.period_end, b.currency, b.amount_minor, x.committed, x.approved, x.reimbursed,
         b.amount_minor - x.committed, round(x.committed * 100.0 / b.amount_minor, 1), b.alert_threshold_pct,
         b.over_budget_action, b.owner_user_id, b.is_active
    from public.budgets b
    cross join lateral app.budget_spend(b) x
   order by b.is_active desc, b.period_start desc, b.name
$$;

-- -----------------------------------------------------------------------------
-- Policies, workflows, mileage rates, exchange rates (configuration)
-- -----------------------------------------------------------------------------
create or replace function public.upsert_policy(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_id uuid; v_cat uuid := nullif(p ->> 'category_id', '')::uuid;
begin
  v_me := app.require_permission('policies.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'expense_policies');
  if v_cat is not null and not exists (select 1 from public.expense_categories where id = v_cat and organisation_id = v_org) then
    raise exception 'Unknown category' using errcode = 'P0001';
  end if;
  perform app.audit_context(case when p_id is null then 'policy.created' else 'policy.updated' end);
  if p_id is null then
    insert into public.expense_policies (organisation_id, name, description, rule_type, category_id, expense_type,
                                         threshold_minor, threshold_days, severity, is_active)
    values (v_org, trim(p ->> 'name'), nullif(trim(p ->> 'description'), ''), (p ->> 'rule_type')::public.policy_rule_type,
            v_cat, nullif(p ->> 'expense_type', '')::public.expense_type, nullif(p ->> 'threshold_minor', '')::bigint,
            nullif(p ->> 'threshold_days', '')::integer, coalesce(nullif(p ->> 'severity', ''), 'warn')::public.policy_severity,
            coalesce((p ->> 'is_active')::boolean, true))
    returning id into v_id;
  else
    update public.expense_policies set name = trim(p ->> 'name'), description = nullif(trim(p ->> 'description'), ''),
           rule_type = (p ->> 'rule_type')::public.policy_rule_type, category_id = v_cat,
           expense_type = nullif(p ->> 'expense_type', '')::public.expense_type,
           threshold_minor = nullif(p ->> 'threshold_minor', '')::bigint, threshold_days = nullif(p ->> 'threshold_days', '')::integer,
           severity = coalesce(nullif(p ->> 'severity', ''), 'warn')::public.policy_severity,
           is_active = coalesce((p ->> 'is_active')::boolean, is_active)
     where id = p_id and organisation_id = v_org returning id into v_id;
    if v_id is null then raise exception 'Policy not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation then
    raise exception 'Please complete the rule: amount rules need an amount, age rules need days, restricted categories need a category'
      using errcode = 'P0001';
end $$;

-- p: {name, description, priority, is_default, is_active, min_amount_minor, max_amount_minor, category_ids[],
--     department_ids[], expense_type, steps:[{name, approver_type, role_code, approver_user_id, required_approvals}]}
create or replace function public.upsert_workflow(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_id uuid; v_step jsonb; v_i integer := 0; v_steps integer;
        v_default boolean := coalesce((p ->> 'is_default')::boolean, false);
begin
  v_me := app.require_permission('workflows.manage');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  v_steps := coalesce(jsonb_array_length(p -> 'steps'), 0);
  if v_steps = 0 or v_steps > 10 then raise exception 'A workflow needs between 1 and 10 steps' using errcode = 'P0001'; end if;
  -- Without the advanced module only the default, single-step workflow can be edited.
  if not app.feature_enabled(v_org, 'advanced_approvals') and (not v_default or v_steps > 1) then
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
    update public.approval_workflows set is_default = false where organisation_id = v_org and is_default and id is distinct from p_id;
  end if;
  if p_id is null then
    insert into public.approval_workflows (organisation_id, name, description, priority, is_default, is_active,
      min_amount_minor, max_amount_minor, category_ids, department_ids, expense_type)
    values (v_org, trim(p ->> 'name'), nullif(trim(p ->> 'description'), ''), coalesce((p ->> 'priority')::integer, 100),
            v_default, coalesce((p ->> 'is_active')::boolean, true), nullif(p ->> 'min_amount_minor', '')::bigint,
            nullif(p ->> 'max_amount_minor', '')::bigint,
            coalesce(array(select jsonb_array_elements_text(p -> 'category_ids'))::uuid[], '{}'),
            coalesce(array(select jsonb_array_elements_text(p -> 'department_ids'))::uuid[], '{}'),
            nullif(p ->> 'expense_type', '')::public.expense_type)
    returning id into v_id;
  else
    update public.approval_workflows set name = trim(p ->> 'name'), description = nullif(trim(p ->> 'description'), ''),
           priority = coalesce((p ->> 'priority')::integer, priority), is_default = v_default,
           is_active = coalesce((p ->> 'is_active')::boolean, is_active),
           min_amount_minor = nullif(p ->> 'min_amount_minor', '')::bigint, max_amount_minor = nullif(p ->> 'max_amount_minor', '')::bigint,
           category_ids = coalesce(array(select jsonb_array_elements_text(p -> 'category_ids'))::uuid[], '{}'),
           department_ids = coalesce(array(select jsonb_array_elements_text(p -> 'department_ids'))::uuid[], '{}'),
           expense_type = nullif(p ->> 'expense_type', '')::public.expense_type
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
  if not exists (select 1 from public.approval_workflows where organisation_id = v_org and is_default and is_active) then
    raise exception 'Keep one active default workflow' using errcode = 'P0001';
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then
    raise exception 'Please check the workflow: each step needs an approver (role or person) and amounts must be valid'
      using errcode = 'P0001';
end $$;

create or replace function public.upsert_mileage_rate(p_id uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_org uuid; v_id uuid;
begin
  v_me := app.require_permission('mileage.manage_rates');
  v_org := v_me.organisation_id;
  perform app.require_writable(v_org);
  perform app.require_feature(v_org, 'mileage');
  perform app.audit_context(case when p_id is null then 'mileage_rate.created' else 'mileage_rate.updated' end);
  if p_id is null then
    insert into public.mileage_rates (organisation_id, name, vehicle_type, unit, currency, rate_minor, threshold_units,
                                      rate_after_threshold_minor, valid_from, valid_to, is_active, notes)
    values (v_org, trim(p ->> 'name'), p ->> 'vehicle_type', p ->> 'unit', upper(p ->> 'currency'), (p ->> 'rate_minor')::numeric,
            nullif(p ->> 'threshold_units', '')::numeric, nullif(p ->> 'rate_after_threshold_minor', '')::numeric,
            (p ->> 'valid_from')::date, nullif(p ->> 'valid_to', '')::date, coalesce((p ->> 'is_active')::boolean, true),
            nullif(trim(p ->> 'notes'), ''))
    returning id into v_id;
  else
    -- Rates used by submitted claims keep their history: only validity, status and notes may change.
    if exists (select 1 from public.mileage_details md join public.expenses e on e.id = md.expense_id
                where md.rate_id = p_id and e.status <> 'draft') then
      update public.mileage_rates set valid_to = nullif(p ->> 'valid_to', '')::date,
             is_active = coalesce((p ->> 'is_active')::boolean, is_active), notes = nullif(trim(p ->> 'notes'), '')
       where id = p_id and organisation_id = v_org returning id into v_id;
    else
      update public.mileage_rates set name = trim(p ->> 'name'), vehicle_type = p ->> 'vehicle_type', unit = p ->> 'unit',
             currency = upper(p ->> 'currency'), rate_minor = (p ->> 'rate_minor')::numeric,
             threshold_units = nullif(p ->> 'threshold_units', '')::numeric,
             rate_after_threshold_minor = nullif(p ->> 'rate_after_threshold_minor', '')::numeric,
             valid_from = (p ->> 'valid_from')::date, valid_to = nullif(p ->> 'valid_to', '')::date,
             is_active = coalesce((p ->> 'is_active')::boolean, is_active), notes = nullif(trim(p ->> 'notes'), '')
       where id = p_id and organisation_id = v_org returning id into v_id;
    end if;
    if v_id is null then raise exception 'Rate not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then
    raise exception 'Please check the rate details (both threshold fields or neither, valid dates and currency)'
      using errcode = 'P0001';
end $$;

create or replace function public.add_exchange_rate(p_from text, p_to text, p_rate numeric, p_rate_date date) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_id uuid;
begin
  v_me := app.require_permission('fx.manage_rates');
  perform app.require_writable(v_me.organisation_id);
  perform app.require_feature(v_me.organisation_id, 'multi_currency');
  if p_rate is null or p_rate <= 0 or p_rate > 1000000 then raise exception 'Enter a valid rate' using errcode = 'P0001'; end if;
  if p_rate_date is null or p_rate_date > app.org_today(v_me.organisation_id) then
    raise exception 'Enter the date the rate applies to (not in the future)' using errcode = 'P0001';
  end if;
  perform app.audit_context('fx.rate_added');
  insert into public.exchange_rates (organisation_id, from_currency, to_currency, rate, rate_date, source, created_by)
  values (v_me.organisation_id, upper(p_from), upper(p_to), round(p_rate, 12), p_rate_date, 'manual', auth.uid())
  on conflict (organisation_id, from_currency, to_currency, rate_date, source)
  do update set rate = excluded.rate, created_by = excluded.created_by, created_at = now()
  returning id into v_id;
  return v_id;
exception when foreign_key_violation or check_violation then
  raise exception 'Choose two different supported currencies' using errcode = 'P0001';
end $$;

-- Service role: import platform reference rates (e.g. ECB daily, base EUR).
-- p_rates: {"USD": 1.0823, "GBP": 0.8412, ...} meaning 1 p_base = rate units of the currency.
create or replace function public.import_reference_rates(p_base text, p_rate_date date, p_source text, p_rates jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_count integer := 0; k text; v numeric;
begin
  for k, v in select key, value::numeric from jsonb_each_text(p_rates) loop
    continue when not exists (select 1 from public.currencies where code = k) or k = p_base or v <= 0;
    insert into public.exchange_rates (organisation_id, from_currency, to_currency, rate, rate_date, source)
    values (null, p_base, k, round(v, 12), p_rate_date, p_source)
    on conflict (organisation_id, from_currency, to_currency, rate_date, source) do update set rate = excluded.rate;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- -----------------------------------------------------------------------------
-- Reporting. Security invoker: Row Level Security decides which expenses count.
-- Definitions (base currency, frozen at submission):
--   Pending approval = status submitted; Approved = status approved (any reimbursement state);
--   Awaiting reimbursement = approved, paid personally, not yet recorded as paid;
--   Reimbursed = recorded as paid; Rejected = status rejected. Drafts and archived are excluded.
-- -----------------------------------------------------------------------------
create or replace view public.expense_register with (security_invoker = true) as
select e.id, e.organisation_id, e.reference, e.expense_type, e.status, e.reimbursement_status, e.employee_id,
       p.full_name as employee_name, p.email as employee_email, e.description, e.category_id, c.name as category_name,
       e.merchant_name, e.receipt_number, e.expense_date, e.currency, e.amount_minor, e.tax_minor, e.base_currency, e.fx_rate,
       e.fx_rate_date, e.fx_source, e.base_amount_minor, e.paid_with, e.department_id, d.name as department_name,
       e.cost_centre_id, cc.code as cost_centre_code, cc.name as cost_centre_name, e.project_id, pr.code as project_code,
       pr.name as project_name, e.is_billable, e.flags, jsonb_array_length(e.flags) as flag_count, e.has_open_duplicate_flag,
       e.current_round, e.submitted_at, e.approved_at, e.rejected_at, e.reimbursed_at, e.created_at, e.updated_at,
       (select count(*) from public.documents doc where doc.expense_id = e.id) as document_count,
       (select count(*) from public.expense_comments cm where cm.expense_id = e.id) as comment_count,
       (select s.name from public.approval_steps s where s.expense_id = e.id and s.round = e.current_round and s.status = 'open'
         order by s.step_order limit 1) as current_step_name
  from public.expenses e
  left join public.profiles p on p.id = e.employee_id
  left join public.expense_categories c on c.id = e.category_id
  left join public.departments d on d.id = e.department_id
  left join public.cost_centres cc on cc.id = e.cost_centre_id
  left join public.projects pr on pr.id = e.project_id;

-- Expenses waiting for the caller's decision (direct or delegated).
create or replace view public.my_approval_queue with (security_invoker = true) as
select r.*, s.id as step_id, s.name as step_name, s.step_order, s.opened_at, s.required_approvals, s.escalated,
       not ((select auth.uid()) = any (s.eligible_user_ids)) as via_delegation
  from public.approval_steps s
  join public.expense_register r on r.id = s.expense_id and r.current_round = s.round
 where s.status = 'open' and r.status = 'submitted'
   and r.employee_id <> (select auth.uid())
   and ((select auth.uid()) = any (s.eligible_user_ids) or s.eligible_user_ids && array(select app.my_delegators()))
   and not exists (select 1 from public.approval_decisions d where d.step_id = s.id and d.decided_by = (select auth.uid()));

-- p_filters: {from, to, status, category_id, employee_id, department_id, cost_centre_id, project_id, scope ('mine'|'team'|'all')}
create or replace function public.filtered_expense_ids(p_filters jsonb) returns setof uuid
language sql stable security invoker set search_path = '' as $$
  select e.id from public.expenses e
   where e.organisation_id = app.current_org()
     and e.status not in ('draft', 'archived')
     and (nullif(p_filters ->> 'from', '') is null or e.expense_date >= (p_filters ->> 'from')::date)
     and (nullif(p_filters ->> 'to', '') is null or e.expense_date <= (p_filters ->> 'to')::date)
     and (nullif(p_filters ->> 'status', '') is null or e.status::text = p_filters ->> 'status'
          or (p_filters ->> 'status' = 'awaiting_reimbursement' and e.status = 'approved' and e.reimbursement_status in ('unpaid', 'scheduled'))
          or (p_filters ->> 'status' = 'reimbursed' and e.reimbursement_status = 'paid'))
     and (nullif(p_filters ->> 'category_id', '') is null or e.category_id = (p_filters ->> 'category_id')::uuid)
     and (nullif(p_filters ->> 'employee_id', '') is null or e.employee_id = (p_filters ->> 'employee_id')::uuid)
     and (nullif(p_filters ->> 'department_id', '') is null or e.department_id = (p_filters ->> 'department_id')::uuid)
     and (nullif(p_filters ->> 'cost_centre_id', '') is null or e.cost_centre_id = (p_filters ->> 'cost_centre_id')::uuid)
     and (nullif(p_filters ->> 'project_id', '') is null or e.project_id = (p_filters ->> 'project_id')::uuid)
     and (coalesce(p_filters ->> 'scope', 'all') <> 'mine' or e.employee_id = auth.uid())
     and (coalesce(p_filters ->> 'scope', 'all') <> 'team' or e.employee_id in (select app.my_reports()))
$$;

create or replace function public.dashboard_summary(p_filters jsonb) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with f as (select e.* from public.expenses e where e.id in (select public.filtered_expense_ids(p_filters)))
  select jsonb_build_object(
    'currency', (select base_currency from public.organisation_settings where organisation_id = app.current_org()),
    'totals', jsonb_build_object(
      'count', (select count(*) from f),
      'pending_count', (select count(*) from f where status = 'submitted'),
      'pending_minor', (select coalesce(sum(base_amount_minor), 0) from f where status = 'submitted'),
      'approved_count', (select count(*) from f where status = 'approved'),
      'approved_minor', (select coalesce(sum(base_amount_minor), 0) from f where status = 'approved'),
      'awaiting_reimbursement_count', (select count(*) from f where status = 'approved' and reimbursement_status in ('unpaid', 'scheduled')),
      'awaiting_reimbursement_minor', (select coalesce(sum(base_amount_minor), 0) from f where status = 'approved' and reimbursement_status in ('unpaid', 'scheduled')),
      'reimbursed_minor', (select coalesce(sum(base_amount_minor), 0) from f where reimbursement_status = 'paid'),
      'rejected_count', (select count(*) from f where status = 'rejected'),
      'changes_requested_count', (select count(*) from f where status = 'changes_requested'),
      'flagged_count', (select count(*) from f where jsonb_array_length(flags) > 0 and status = 'submitted')),
    'by_category', coalesce((select jsonb_agg(x order by x.total_minor desc) from (
        select c.name as label, count(*) as count, sum(f.base_amount_minor) as total_minor
          from f left join public.expense_categories c on c.id = f.category_id
         where f.status in ('submitted', 'approved') group by c.name) x), '[]'),
    'by_month', coalesce((select jsonb_agg(x order by x.month) from (
        select to_char(date_trunc('month', expense_date), 'YYYY-MM') as month, count(*) as count,
               sum(base_amount_minor) as total_minor
          from f where status in ('submitted', 'approved') group by 1) x), '[]'),
    'by_employee', coalesce((select jsonb_agg(x order by x.total_minor desc) from (
        select p.full_name as label, count(*) as count, sum(f.base_amount_minor) as total_minor
          from f left join public.profiles p on p.id = f.employee_id
         where f.status in ('submitted', 'approved') group by p.full_name order by 3 desc limit 15) x), '[]'),
    'by_cost_centre', coalesce((select jsonb_agg(x order by x.total_minor desc) from (
        select coalesce(cc.code || ' · ' || cc.name, 'Unassigned') as label, count(*) as count, sum(f.base_amount_minor) as total_minor
          from f left join public.cost_centres cc on cc.id = f.cost_centre_id
         where f.status in ('submitted', 'approved') group by 1) x), '[]'),
    'by_project', coalesce((select jsonb_agg(x order by x.total_minor desc) from (
        select coalesce(pr.code || ' · ' || pr.name, 'No project') as label, count(*) as count, sum(f.base_amount_minor) as total_minor
          from f left join public.projects pr on pr.id = f.project_id
         where f.status in ('submitted', 'approved') group by 1) x), '[]'))
$$;

-- Export / data access audit (core).
create or replace function public.log_export(p_kind text, p_details jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  perform app.write_audit(v_me.organisation_id, 'export.' || left(regexp_replace(coalesce(p_kind, 'data'), '[^a-z_]', '', 'g'), 40),
    'export', null, null, null, p_details);
end $$;
