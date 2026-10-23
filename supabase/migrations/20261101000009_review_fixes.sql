-- =============================================================================
-- Sanqo Expense — 0009 Fixes from implementation review
-- Language: PostgreSQL
--  * platform_get_organisation writes an audit row → must be VOLATILE (PostgREST runs
--    STABLE functions in read-only transactions).
--  * Read access for finance roles: reimbursement managers can read approved expenses and
--    company-wide report viewers can read submitted expenses (custom roles may hold these
--    permissions without expenses.view_all).
--  * cancel_batch respects read-only workspaces; filtered ids are ordered.
--  * Mileage rate repricing on used rates raises instead of silently ignoring.
--  * Workflow references validated; required approvals capped at the eligible count.
-- =============================================================================

alter function public.platform_get_organisation(uuid) volatile;

create or replace function app.can_view_expense(p_expense uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.expenses e
     where e.id = p_expense and e.organisation_id = app.current_org()
       and (e.employee_id = auth.uid()
            or app.has_permission('expenses.view_all')
            or (app.has_permission('reports.view_all') and e.status not in ('draft', 'archived'))
            or (app.has_permission('reimbursements.manage') and e.status = 'approved')
            or ((app.has_permission('expenses.view_team') or app.has_permission('reports.view_team'))
                and e.employee_id in (select app.my_reports()))
            or e.id in (select app.expenses_i_approve())))
$$;

drop policy expenses_read on public.expenses;
create policy expenses_read on public.expenses for select to authenticated
  using (organisation_id = (select app.current_org()) and (
           employee_id = (select auth.uid())
        or (select app.has_permission('expenses.view_all'))
        or ((select app.has_permission('reports.view_all')) and status not in ('draft', 'archived'))
        or ((select app.has_permission('reimbursements.manage')) and status = 'approved')
        or (((select app.has_permission('expenses.view_team')) or (select app.has_permission('reports.view_team')))
            and employee_id in (select app.my_reports()))
        or id in (select app.expenses_i_approve())));

create or replace function public.cancel_batch(p_batch_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_b public.reimbursement_batches;
begin
  v_me := app.require_permission('reimbursements.manage');
  perform app.require_writable(v_me.organisation_id);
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
   order by e.expense_date desc nulls last, e.id
$$;

-- Price fields of a rate used by submitted claims cannot change: raise instead of ignoring.
create or replace function app.mileage_rate_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.rate_minor, new.threshold_units, new.rate_after_threshold_minor, new.unit, new.currency, new.vehicle_type, new.valid_from)
     is distinct from (old.rate_minor, old.threshold_units, old.rate_after_threshold_minor, old.unit, old.currency, old.vehicle_type, old.valid_from)
     and exists (select 1 from public.mileage_details md join public.expenses e on e.id = md.expense_id
                  where md.rate_id = old.id and e.status <> 'draft') then
    raise exception 'This rate has been used on submitted claims. End it (set "valid to") and create a new rate instead.'
      using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_mileage_rate_guard before update on public.mileage_rates
  for each row execute function app.mileage_rate_guard();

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
    update public.mileage_rates set
           name = coalesce(nullif(trim(p ->> 'name'), ''), name),
           vehicle_type = coalesce(p ->> 'vehicle_type', vehicle_type), unit = coalesce(p ->> 'unit', unit),
           currency = coalesce(upper(p ->> 'currency'), currency),
           rate_minor = coalesce((p ->> 'rate_minor')::numeric, rate_minor),
           threshold_units = case when p ? 'threshold_units' then nullif(p ->> 'threshold_units', '')::numeric else threshold_units end,
           rate_after_threshold_minor = case when p ? 'rate_after_threshold_minor' then nullif(p ->> 'rate_after_threshold_minor', '')::numeric else rate_after_threshold_minor end,
           valid_from = coalesce((p ->> 'valid_from')::date, valid_from),
           valid_to = case when p ? 'valid_to' then nullif(p ->> 'valid_to', '')::date else valid_to end,
           is_active = coalesce((p ->> 'is_active')::boolean, is_active),
           notes = case when p ? 'notes' then nullif(trim(p ->> 'notes'), '') else notes end
     where id = p_id and organisation_id = v_org returning id into v_id;
    if v_id is null then raise exception 'Rate not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
exception
  when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then
    raise exception 'Please check the rate details (both threshold fields or neither, valid dates and currency)'
      using errcode = 'P0001';
end $$;

-- Workflow references must belong to the company; named approvers must be active.
create or replace function app.workflow_refs_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'approval_workflows' then
    if exists (select 1 from unnest(new.category_ids) c where not exists
                (select 1 from public.expense_categories x where x.id = c and x.organisation_id = new.organisation_id))
       or exists (select 1 from unnest(new.department_ids) d where not exists
                (select 1 from public.departments x where x.id = d and x.organisation_id = new.organisation_id)) then
      raise exception 'Workflow conditions refer to unknown categories or departments' using errcode = 'P0001';
    end if;
  elsif new.approver_user_id is not null and not exists (select 1 from public.memberships m
          where m.organisation_id = new.organisation_id and m.user_id = new.approver_user_id and m.status = 'active') then
    raise exception 'The chosen approver is not an active member' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_workflow_refs before insert or update on public.approval_workflows
  for each row execute function app.workflow_refs_guard();
create trigger trg_workflow_step_refs before insert or update on public.approval_workflow_steps
  for each row execute function app.workflow_refs_guard();

-- Never require more approvals than there are eligible approvers (prevents stuck expenses).
create or replace function app.open_step(p_step_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_step public.approval_steps; v_exp public.expenses; v_res record; v_user uuid; v_name text;
begin
  select * into v_step from public.approval_steps where id = p_step_id for update;
  select * into v_exp from public.expenses where id = v_step.expense_id;
  select * into v_res from app.resolve_step_approvers(v_step, v_exp);
  update public.approval_steps set status = 'open', opened_at = now(), eligible_user_ids = v_res.eligible,
         escalated = v_res.escalated, required_approvals = least(required_approvals, cardinality(v_res.eligible))
   where id = v_step.id;
  select full_name into v_name from public.profiles where id = v_exp.employee_id;
  foreach v_user in array v_res.eligible loop
    perform app.notify(v_exp.organisation_id, v_user, 'approval.requested',
      'Approval needed: ' || v_exp.reference,
      coalesce(nullif(v_name, ''), 'A colleague') || ' submitted ' || v_exp.reference || ' for approval (' || v_step.name || ').',
      '/expenses/' || v_exp.id, v_exp.id);
  end loop;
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

-- Re-apply the grant pattern for objects (re)created in this migration.
revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app from public, anon, authenticated;
grant execute on function app.current_org(), app.has_permission(text), app.is_platform_admin(), app.my_reports(),
  app.my_delegators(), app.expenses_i_approve(), app.budget_spend(public.budgets), app.jwt_aal() to authenticated;
grant execute on function public.cancel_batch(uuid, text), public.filtered_expense_ids(jsonb),
  public.upsert_mileage_rate(uuid, jsonb), public.my_feature_matrix(), public.platform_get_organisation(uuid) to authenticated;
grant execute on function public.get_invitation(text) to anon;
grant execute on all functions in schema app to service_role;
