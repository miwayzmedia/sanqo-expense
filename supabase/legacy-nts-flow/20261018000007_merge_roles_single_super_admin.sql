-- =============================================================================
-- NTS Flow — 0007 Role simplification
-- Language: PostgreSQL (plpgsql)
--
-- 1. Head Office and Finance are merged into ONE role, "Head Office", which
--    approves expenses, records payments, sets accounting/VAT treatment, makes
--    controlled corrections, manages standard employees and runs reports.
-- 2. Each organisation has exactly ONE Super Admin. The role can be handed to
--    someone else with transfer_super_admin(), never duplicated.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Merge Finance into Head Office
-- ---------------------------------------------------------------------------
update public.roles
   set name = 'Head Office',
       description = 'Company-wide monitoring, approvals, payments, VAT/accounting, reports and employee management'
 where organisation_id is null and code = 'head_office_admin';

-- Head Office receives every permission Finance had
insert into public.role_permissions (role_id, permission_code)
select ho.id, rp.permission_code
  from public.roles ho
  join public.roles fin on fin.organisation_id is null and fin.code = 'finance'
  join public.role_permissions rp on rp.role_id = fin.id
 where ho.organisation_id is null and ho.code = 'head_office_admin'
on conflict do nothing;

-- Existing Finance users become Head Office users
insert into public.user_roles (user_id, organisation_id, role_id, granted_by, granted_at)
select ur.user_id, ur.organisation_id, ho.id, ur.granted_by, ur.granted_at
  from public.user_roles ur
  join public.roles fin on fin.id = ur.role_id and fin.organisation_id is null and fin.code = 'finance'
  cross join public.roles ho
 where ho.organisation_id is null and ho.code = 'head_office_admin'
on conflict do nothing;

delete from public.user_roles ur using public.roles fin
 where fin.id = ur.role_id and fin.organisation_id is null and fin.code = 'finance';

-- Approval rules no longer refer to a separate Finance role
update public.approval_rules
   set approver_role_codes = array(select distinct unnest(array_replace(approver_role_codes, 'finance', 'head_office_admin')))
 where 'finance' = any(approver_role_codes);
update public.approval_requests
   set approver_role_codes = array(select distinct unnest(array_replace(approver_role_codes, 'finance', 'head_office_admin')))
 where 'finance' = any(approver_role_codes);

delete from public.roles where organisation_id is null and code = 'finance';

-- New organisations get the merged default approval rule
create or replace function app.provision_organisation(p_name text, p_slug text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  insert into public.organisations (name, slug) values (trim(p_name), p_slug) returning id into v_org;
  insert into public.application_settings (organisation_id) values (v_org);
  insert into app.org_counters (organisation_id) values (v_org);
  insert into public.expense_categories (organisation_id, name, sort_order, is_other) values
    (v_org, 'Fuel & Vehicle', 10, false), (v_org, 'Travel & Accommodation', 20, false),
    (v_org, 'Tools & Equipment', 30, false), (v_org, 'Materials & Supplies', 40, false),
    (v_org, 'Repairs & Maintenance', 50, false), (v_org, 'Staff Expenses', 60, false),
    (v_org, 'Office & Administration', 70, false), (v_org, 'Subcontractors & Services', 80, false),
    (v_org, 'Other', 1000, true);
  -- Initial policy: one approval by Head Office or the Super Admin, any amount.
  insert into public.approval_rules (organisation_id, name, min_amount_minor, max_amount_minor,
                                     approver_role_codes, required_approvals, priority)
  values (v_org, 'Default — any amount', 0, null, array['super_admin', 'head_office_admin'], 1, 100);
  insert into public.retention_policies (organisation_id, record_type, retain_years, notes) values
    (v_org, 'expenses_and_documents', 6, 'Default placeholder; confirm with your accountant.'),
    (v_org, 'audit_logs', 7, 'Default placeholder; confirm with your accountant.'),
    (v_org, 'notifications', 2, 'Operational data only.');
  return v_org;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Exactly one Super Admin per organisation
-- ---------------------------------------------------------------------------
create or replace function app.one_super_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.roles r where r.id = new.role_id and r.code = 'super_admin')
     and exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                  where ur.organisation_id = new.organisation_id and r.code = 'super_admin'
                    and ur.user_id <> new.user_id) then
    raise exception 'There can only be one Super Admin. Use "Transfer Super Admin" to hand the role over.'
      using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists trg_one_super_admin on public.user_roles;
create trigger trg_one_super_admin before insert on public.user_roles
  for each row execute function app.one_super_admin();

-- Hand the Super Admin role to another active person in the organisation.
-- The current Super Admin keeps working as Head Office.
create or replace function public.transfer_super_admin(p_new_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_target public.user_profiles; v_super uuid; v_ho uuid;
begin
  v_me := app.require_permission('users.manage_privileged');
  if not exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                  where ur.user_id = v_me.id and r.code = 'super_admin') then
    raise exception 'Only the Super Admin can transfer the role' using errcode = '42501';
  end if;
  select * into v_target from public.user_profiles
   where id = p_new_user and organisation_id = v_me.organisation_id;
  if v_target.id is null then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if v_target.id = v_me.id then
    raise exception 'You are already the Super Admin' using errcode = 'P0001';
  end if;
  if v_target.status <> 'active' then
    raise exception 'The new Super Admin must have an active account' using errcode = 'P0001';
  end if;
  select id into v_super from public.roles where organisation_id is null and code = 'super_admin';
  select id into v_ho from public.roles where organisation_id is null and code = 'head_office_admin';

  perform app.audit_context('user.super_admin_transferred');
  delete from public.user_roles where user_id = v_me.id and role_id = v_super;
  insert into public.user_roles (user_id, organisation_id, role_id, granted_by)
  values (v_me.id, v_me.organisation_id, v_ho, v_me.id) on conflict do nothing;
  insert into public.user_roles (user_id, organisation_id, role_id, granted_by)
  values (v_target.id, v_me.organisation_id, v_super, v_me.id) on conflict do nothing;
  perform app.notify(v_me.organisation_id, v_target.id, 'user.super_admin',
    'You are now the NTS Flow Super Admin', 'Set up two-step verification if you have not already.', null);
end $$;

revoke execute on function public.transfer_super_admin(uuid) from public, anon;
grant execute on function public.transfer_super_admin(uuid) to authenticated;
