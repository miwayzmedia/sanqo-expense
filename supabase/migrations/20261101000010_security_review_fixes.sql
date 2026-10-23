-- =============================================================================
-- Sanqo Expense — 0010 Security review fixes (independent review, 22/10/2026)
-- Language: PostgreSQL
--  H1  decide_expense: one decision per principal (delegate + delegator can't both count).
--  M1  Privileged permissions are catalogued; custom roles holding any of them need MFA.
--  M2  Department routing uses the employee's own department; coding differences are flagged.
--  M4  Invitation emails are rate limited (per link and per organisation per day).
--  L1  Merchant creator hidden from colleagues.   L2  role_permissions scoped to visible roles.
--  L3  log_export validates kind and size.        L6  No self-review of duplicate flags.
-- =============================================================================

alter table public.permissions add column is_privileged boolean not null default true;
update public.permissions set is_privileged = false
 where code in ('expenses.create_own', 'expenses.view_team', 'expenses.approve', 'reports.view_team', 'budgets.view', 'members.view');
update public.roles r set is_privileged = exists (
    select 1 from public.role_permissions rp join public.permissions p on p.code = rp.permission_code
     where rp.role_id = r.id and p.is_privileged)
 where r.organisation_id is not null and not r.is_system;

create unique index approval_decisions_one_per_principal on public.approval_decisions (step_id, (coalesce(on_behalf_of, decided_by)));

alter table public.notification_deliveries add column invitation_id uuid references public.invitations(id);
create index notification_deliveries_invitation_idx on public.notification_deliveries (invitation_id) where invitation_id is not null;

create or replace function app.assert_invitation_rate(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_trial boolean; v_count integer;
begin
  select s.status = 'trialing' and s.stripe_subscription_id is null into v_trial from public.subscriptions s where s.organisation_id = p_org;
  select count(*) into v_count from public.audit_logs a
   where a.organisation_id = p_org and a.event in ('invitation.created', 'invitation.resent') and a.created_at > now() - interval '24 hours'
     and a.entity_type = 'invitations';
  if v_count >= (case when coalesce(v_trial, true) then 50 else 500 end) then
    raise exception 'Too many invitations in the last 24 hours. Please try again tomorrow or contact Sanqo support.' using errcode = 'P0001';
  end if;
end $$;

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
  -- One decision per principal: a delegate acting for someone who already decided (or vice versa)
  -- must not count twice towards a multi-approver step.
  if exists (select 1 from public.approval_decisions d where d.step_id = v_step.id
              and (coalesce(d.on_behalf_of, d.decided_by) = coalesce(v_behalf, auth.uid())
                   or d.decided_by = auth.uid() or d.on_behalf_of = auth.uid())) then
    raise exception 'This approver has already decided on this step' using errcode = 'P0001';
  end if;

  perform app.audit_context('expense.' || p_decision::text, p_comment);
  insert into public.approval_decisions (organisation_id, expense_id, step_id, round, decided_by, on_behalf_of, decision, comment)
  values (v_e.organisation_id, v_e.id, v_step.id, v_e.current_round, auth.uid(), v_behalf, p_decision,
          nullif(left(trim(coalesce(p_comment, '')), 2000), ''));

  if p_decision = 'approved' then
    select count(distinct coalesce(on_behalf_of, decided_by)) into v_count from public.approval_decisions
     where step_id = v_step.id and decision = 'approved';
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
  -- Privileged (MFA-required) when any permission is marked privileged in the catalogue.
  v_priv := exists (select 1 from public.permissions where code = any (coalesce(p_permissions, '{}')) and is_privileged);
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
  if exists (select 1 from public.expenses where id = v_f.expense_id and employee_id = auth.uid()) then
    raise exception 'You cannot review duplicate flags on your own expense' using errcode = '42501';
  end if;
  perform app.audit_context('duplicate.reviewed', p_note);
  update public.duplicate_flags set status = p_status, reviewed_by = auth.uid(), reviewed_at = now(),
         review_note = nullif(left(trim(coalesce(p_note, '')), 1000), '') where id = v_f.id;
  update public.expenses e set has_open_duplicate_flag = exists (
    select 1 from public.duplicate_flags f where f.expense_id = e.id and f.status = 'open') where e.id = v_f.expense_id;
end $$;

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

  -- Coding that differs from the employee's own department/cost centre is shown to approvers
  -- (routing and budgets follow the expense coding, so a different choice must be visible).
  if exists (select 1 from public.memberships m where m.organisation_id = p_exp.organisation_id and m.user_id = p_exp.employee_id
              and ((m.cost_centre_id is not null and p_exp.cost_centre_id is distinct from m.cost_centre_id)
                or (m.department_id is not null and p_exp.department_id is distinct from m.department_id))) then
    v_flags := v_flags || app.flag('core', 'coding_differs', 'warn',
      'Coded to a different department or cost centre than the employee''s own.');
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

create or replace function app.select_workflow(p_exp public.expenses) returns uuid
language sql stable security definer set search_path = '' as $$
  select w.id from public.approval_workflows w
   where w.organisation_id = p_exp.organisation_id and w.is_active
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

create or replace function public.queue_invitation_email(p_invitation_id uuid, p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships; v_inv public.invitations; v_id uuid; v_org text; v_inviter text;
begin
  v_me := app.require_permission('members.invite');
  select * into v_inv from public.invitations where id = p_invitation_id and organisation_id = v_me.organisation_id
     and accepted_at is null and revoked_at is null and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_inv.id is null then raise exception 'Invitation not found' using errcode = 'P0002'; end if;
  -- Abuse guards: at most one email per invitation link per 10 minutes and 5 in total.
  if exists (select 1 from public.notification_deliveries where invitation_id = v_inv.id and created_at > now() - interval '10 minutes')
     or (select count(*) from public.notification_deliveries where invitation_id = v_inv.id) >= 5 then
    raise exception 'This invitation email was sent recently. Please wait before sending it again.' using errcode = 'P0001';
  end if;
  select name into v_org from public.organisations where id = v_inv.organisation_id;
  select full_name into v_inviter from public.profiles where id = auth.uid();
  insert into public.notification_deliveries (organisation_id, user_id, invitation_id, template, to_email, subject, body_text)
  values (v_inv.organisation_id, null, v_inv.id, 'invitation', v_inv.email, 'You''re invited to ' || v_org || ' on Sanqo Expense',
          coalesce(nullif(v_inviter, ''), 'Your administrator') || ' invited you to join ' || v_org ||
          E' on Sanqo Expense.\n\nAccept the invitation (valid for 7 days):\n{{site_url}}/invite/' || p_token ||
          E'\n\nIf you were not expecting this, you can ignore this email.')
  returning id into v_id;
  return v_id;
end $$;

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
  perform app.assert_invitation_rate(v_me.organisation_id);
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
  perform app.assert_invitation_rate(v_me.organisation_id);
  perform app.audit_context('invitation.resent');
  update public.invitations set token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
         expires_at = now() + interval '7 days' where id = v_inv.id;
  return jsonb_build_object('invitation_id', v_inv.id, 'token', v_token, 'email', v_inv.email,
    'organisation_name', (select name from public.organisations where id = v_me.organisation_id),
    'inviter_name', (select full_name from public.profiles where id = auth.uid()));
end $$;

create or replace function public.log_export(p_kind text, p_details jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.memberships;
begin
  v_me := app.require_member();
  if p_kind !~ '^[a-z_]{2,40}$' then raise exception 'Invalid export kind' using errcode = 'P0001'; end if;
  if p_details is not null and length(p_details::text) > 4000 then
    raise exception 'Export details are too large' using errcode = 'P0001';
  end if;
  perform app.write_audit(v_me.organisation_id, 'export.' || left(regexp_replace(coalesce(p_kind, 'data'), '[^a-z_]', '', 'g'), 40),
    'export', null, null, null, p_details);
end $$;

-- L1: colleagues may see merchant names (for autocomplete) but not who created them.
revoke select on public.merchants from authenticated;
grant select (id, organisation_id, name, normalised_name, tax_number, created_at) on public.merchants to authenticated;

-- L2: role permissions only for roles the caller can see (system roles + own organisation).
drop policy role_permissions_read on public.role_permissions;
create policy role_permissions_read on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id));

revoke execute on function app.assert_invitation_rate(uuid) from public, anon, authenticated;
grant execute on function app.assert_invitation_rate(uuid) to service_role;
