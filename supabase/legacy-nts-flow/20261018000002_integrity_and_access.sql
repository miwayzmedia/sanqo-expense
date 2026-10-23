-- =============================================================================
-- NTS Flow — 0002 Integrity triggers, access helpers and Row Level Security
-- Language: PostgreSQL (plpgsql)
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

create trigger trg_user_profiles_updated before update on public.user_profiles
  for each row execute function app.set_updated_at();
create trigger trg_expenses_updated before update on public.expenses
  for each row execute function app.set_updated_at();
create trigger trg_invoices_updated before update on public.invoices
  for each row execute function app.set_updated_at();
create trigger trg_categories_updated before update on public.expense_categories
  for each row execute function app.set_updated_at();
create trigger trg_settings_updated before update on public.application_settings
  for each row execute function app.set_updated_at();
create trigger trg_rules_updated before update on public.approval_rules
  for each row execute function app.set_updated_at();

-- Block UPDATE/DELETE on append-only tables. A narrowly-scoped session flag set
-- only inside the retention purge function allows lawful destruction.
create or replace function app.block_mutation() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('nts.retention_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception '% on % is not permitted: records are append-only', tg_op, tg_table_name
    using errcode = 'P0001';
end $$;

create trigger trg_audit_logs_immutable before update or delete on public.audit_logs
  for each row execute function app.block_mutation();
create trigger trg_payments_immutable before update or delete on public.payments
  for each row execute function app.block_mutation();
create trigger trg_approval_decisions_immutable before update or delete on public.approval_decisions
  for each row execute function app.block_mutation();
create trigger trg_documents_immutable before update or delete on public.documents
  for each row execute function app.block_mutation();

-- -----------------------------------------------------------------------------
-- Audit trail (row-level, captures before/after for key tables)
-- -----------------------------------------------------------------------------
create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid;
  v_id text;
  v_before jsonb;
  v_after jsonb;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after := to_jsonb(new); end if;
  -- Skip no-op updates
  if tg_op = 'UPDATE' and (v_before - 'updated_at') = (v_after - 'updated_at') then
    return new;
  end if;
  v_org := coalesce((v_after ->> 'organisation_id'), (v_before ->> 'organisation_id'))::uuid;
  v_id := coalesce(v_after ->> 'id', v_before ->> 'id', v_after ->> 'user_id', v_before ->> 'user_id');
  insert into public.audit_logs (organisation_id, actor_id, event, entity_type, entity_id, reason, before_data, after_data)
  values (
    v_org,
    auth.uid(),
    coalesce(nullif(current_setting('nts.audit_event', true), ''), tg_table_name || '.' || lower(tg_op)),
    tg_table_name,
    v_id,
    nullif(current_setting('nts.audit_reason', true), ''),
    v_before,
    v_after
  );
  return coalesce(new, old);
end $$;

create trigger trg_audit_expenses after insert or update on public.expenses
  for each row execute function app.audit_row();
create trigger trg_audit_documents after insert on public.documents
  for each row execute function app.audit_row();
create trigger trg_audit_invoices after insert or update on public.invoices
  for each row execute function app.audit_row();
create trigger trg_audit_payments after insert on public.payments
  for each row execute function app.audit_row();
create trigger trg_audit_decisions after insert on public.approval_decisions
  for each row execute function app.audit_row();
create trigger trg_audit_requests after insert or update on public.approval_requests
  for each row execute function app.audit_row();
create trigger trg_audit_dupes after insert or update on public.duplicate_flags
  for each row execute function app.audit_row();
create trigger trg_audit_profiles after insert or update on public.user_profiles
  for each row execute function app.audit_row();
create trigger trg_audit_user_roles after insert or delete on public.user_roles
  for each row execute function app.audit_row();
create trigger trg_audit_assignments after insert or delete on public.user_assignments
  for each row execute function app.audit_row();
create trigger trg_audit_settings after insert or update on public.application_settings
  for each row execute function app.audit_row();
create trigger trg_audit_categories after insert or update on public.expense_categories
  for each row execute function app.audit_row();
create trigger trg_audit_rules after insert or update or delete on public.approval_rules
  for each row execute function app.audit_row();
create trigger trg_audit_retention after insert or update on public.retention_policies
  for each row execute function app.audit_row();
create trigger trg_audit_extractions after insert or update on public.document_extractions
  for each row execute function app.audit_row();

-- -----------------------------------------------------------------------------
-- Expense integrity rules
-- -----------------------------------------------------------------------------

-- Assign a permanent, unique, concurrency-safe reference on insert.
create or replace function app.expenses_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_seq bigint;
  v_prefix text;
begin
  if new.status <> 'draft' then
    raise exception 'Expenses must be created as drafts and submitted with a supporting document'
      using errcode = 'P0001';
  end if;
  -- Row lock on the counter serialises concurrent inserts; rollback restores it.
  update app.org_counters set expense_seq = expense_seq + 1
   where organisation_id = new.organisation_id
   returning expense_seq into v_seq;
  if v_seq is null then
    raise exception 'Organisation % is not provisioned', new.organisation_id;
  end if;
  select expense_reference_prefix into v_prefix
    from public.application_settings where organisation_id = new.organisation_id;
  new.reference_number := v_seq;
  new.reference := coalesce(v_prefix, 'NTS-EXP-') || lpad(v_seq::text, 6, '0');
  new.payment_status := 'unpaid';
  new.amount_paid_minor := 0;
  return new;
end $$;

create trigger trg_expenses_before_insert before insert on public.expenses
  for each row execute function app.expenses_before_insert();

create or replace function app.valid_status_transition(p_from public.approval_status, p_to public.approval_status)
returns boolean language sql immutable as $$
  select p_from = p_to or (p_from, p_to) in (
    ('draft', 'submitted'), ('draft', 'archived'),
    ('submitted', 'under_review'), ('submitted', 'approved'), ('submitted', 'rejected'),
    ('submitted', 'changes_requested'),
    ('under_review', 'approved'), ('under_review', 'rejected'), ('under_review', 'changes_requested'),
    ('changes_requested', 'submitted'), ('changes_requested', 'archived'),
    ('approved', 'under_review'),   -- only via controlled correction (re-approval)
    ('approved', 'archived'),
    ('rejected', 'archived')
  )
$$;

create or replace function app.expenses_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_correction boolean := coalesce(current_setting('nts.correction', true), '') = 'on';
  v_editable boolean := old.status in ('draft', 'changes_requested');
begin
  -- Permanent identity fields
  if new.id <> old.id or new.organisation_id <> old.organisation_id
     or new.reference <> old.reference or new.reference_number <> old.reference_number
     or new.employee_id <> old.employee_id or new.created_by <> old.created_by
     or new.created_at <> old.created_at then
    raise exception 'Expense identity fields (reference, owner, organisation) are permanent'
      using errcode = 'P0001';
  end if;

  if not app.valid_status_transition(old.status, new.status) then
    raise exception 'Invalid status transition % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  if old.status = 'approved' and new.status = 'under_review' and not v_correction then
    raise exception 'Approved expenses can only return to review through a controlled correction'
      using errcode = 'P0001';
  end if;

  -- The employee's original description can only change while the employee is editing.
  if new.description is distinct from old.description and not v_editable then
    raise exception 'The original expense description cannot be changed after submission'
      using errcode = 'P0001';
  end if;

  -- Financial fields are locked once submitted, except through a controlled correction.
  if not v_editable and not v_correction and (
       new.amount_minor is distinct from old.amount_minor
    or new.net_minor is distinct from old.net_minor
    or new.vat_minor is distinct from old.vat_minor
    or new.vat_rate is distinct from old.vat_rate
    or new.currency is distinct from old.currency
    or new.purchase_date is distinct from old.purchase_date
    or new.supplier_id is distinct from old.supplier_id
    or new.supplier_name is distinct from old.supplier_name
    or new.category_id is distinct from old.category_id
    or new.paid_by is distinct from old.paid_by
    or new.payment_method is distinct from old.payment_method
    or new.department_id is distinct from old.department_id
    or new.region_id is distinct from old.region_id
    or new.site_id is distinct from old.site_id) then
    raise exception 'Submitted expense details are locked; use a controlled correction'
      using errcode = 'P0001';
  end if;

  -- COMPULSORY EVIDENCE: no expense may leave draft without at least one document.
  if new.status in ('submitted', 'under_review', 'changes_requested', 'approved', 'rejected')
     and not exists (select 1 from public.documents d where d.expense_id = new.id) then
    raise exception 'A receipt or invoice must be attached before this expense can be submitted'
      using errcode = 'P0001';
  end if;

  -- Payment status is derived from payments; never paid beyond the amount.
  if new.amount_paid_minor > coalesce(new.amount_minor, 0) then
    raise exception 'Payments cannot exceed the expense amount' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger trg_expenses_before_update before update on public.expenses
  for each row execute function app.expenses_before_update();

-- Expenses are never hard-deleted by the application.
create or replace function app.expenses_before_delete() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('nts.retention_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'Expenses cannot be deleted; archive them instead' using errcode = 'P0001';
end $$;
create trigger trg_expenses_before_delete before delete on public.expenses
  for each row execute function app.expenses_before_delete();

-- The "Other" category must always exist and stay active.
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

-- No user may record an approval decision on their own expense.
create or replace function app.decisions_no_self_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.expenses e where e.id = new.expense_id and e.employee_id = new.decided_by) then
    raise exception 'You cannot review or approve your own expense' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger trg_decisions_no_self before insert on public.approval_decisions
  for each row execute function app.decisions_no_self_approval();

-- -----------------------------------------------------------------------------
-- Access helpers (used by RLS policies and business functions)
-- -----------------------------------------------------------------------------
create or replace function app.jwt_aal() returns text
language sql stable as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1')
$$;

-- Organisation of the signed-in user, only while their account is active.
create or replace function app.current_org() returns uuid
language sql stable security definer set search_path = '' as $$
  select p.organisation_id from public.user_profiles p
   where p.id = auth.uid() and p.status = 'active'
$$;

-- True when the active user holds a permission through any role. Permissions
-- from privileged roles only count after MFA (aal2) when the org requires it.
create or replace function app.has_permission(p_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.user_roles ur
      join public.user_profiles up on up.id = ur.user_id and up.status = 'active'
      join public.roles r on r.id = ur.role_id
      join public.role_permissions rp on rp.role_id = r.id and rp.permission_code = p_code
      left join public.application_settings s on s.organisation_id = up.organisation_id
     where ur.user_id = auth.uid()
       and (not r.is_privileged
            or not coalesce(s.mfa_required_for_privileged, true)
            or app.jwt_aal() = 'aal2')
  )
$$;

-- Does the active user manage (as Area Manager) the given region/site?
create or replace function app.manages_location(p_region uuid, p_site uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_permission('expenses.view_assigned') and exists (
    select 1 from public.user_assignments a
     where a.user_id = auth.uid() and a.scope = 'manager'
       and (
         (p_site is not null and a.site_id = p_site)
         or (p_region is not null and a.region_id = p_region)
         or (p_site is not null and a.region_id is not null and exists (
               select 1 from public.sites s where s.id = p_site and s.region_id = a.region_id))
       )
  )
$$;

create or replace function app.can_view_expense(p_org uuid, p_employee uuid, p_region uuid, p_site uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_org = app.current_org() and (
       p_employee = auth.uid()
    or app.has_permission('expenses.view_all')
    or app.manages_location(p_region, p_site)
  )
$$;

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table public.organisations enable row level security;
alter table public.departments enable row level security;
alter table public.regions enable row level security;
alter table public.sites enable row level security;
alter table public.user_profiles enable row level security;
alter table public.permissions enable row level security;
alter table public.roles enable row level security;
alter table public.role_permissions enable row level security;
alter table public.user_roles enable row level security;
alter table public.user_assignments enable row level security;
alter table public.application_settings enable row level security;
alter table public.expense_categories enable row level security;
alter table public.accounting_classifications enable row level security;
alter table public.approval_rules enable row level security;
alter table public.retention_policies enable row level security;
alter table public.suppliers enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_line_items enable row level security;
alter table public.invoices enable row level security;
alter table public.documents enable row level security;
alter table public.document_extractions enable row level security;
alter table public.duplicate_flags enable row level security;
alter table public.approval_requests enable row level security;
alter table public.approval_decisions enable row level security;
alter table public.payments enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

-- Organisation-scoped reference data readable by any active member
create policy org_read on public.organisations for select to authenticated
  using (id = (select app.current_org()));
create policy dept_read on public.departments for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy region_read on public.regions for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy site_read on public.sites for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy settings_read on public.application_settings for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy categories_read on public.expense_categories for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy classifications_read on public.accounting_classifications for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy rules_read on public.approval_rules for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy retention_read on public.retention_policies for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('retention.manage')));
create policy suppliers_read on public.suppliers for select to authenticated
  using (organisation_id = (select app.current_org()));
create policy permissions_read on public.permissions for select to authenticated using (true);
create policy roles_read on public.roles for select to authenticated
  using (organisation_id is null or organisation_id = (select app.current_org()));
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);

-- People
create policy profiles_read on public.user_profiles for select to authenticated
  using (
    id = auth.uid()
    or (organisation_id = (select app.current_org()) and (
         (select app.has_permission('users.manage'))
      or (select app.has_permission('expenses.view_all'))
      or (select app.has_permission('expenses.approve'))
      or (select app.has_permission('audit.view'))
      or (select app.has_permission('expenses.view_assigned'))))
  );
create policy user_roles_read on public.user_roles for select to authenticated
  using (
    user_id = auth.uid()
    or (organisation_id = (select app.current_org()) and (
         (select app.has_permission('users.manage')) or (select app.has_permission('audit.view'))))
  );
create policy assignments_read on public.user_assignments for select to authenticated
  using (
    user_id = auth.uid()
    or (organisation_id = (select app.current_org()) and (
         (select app.has_permission('users.manage')) or (select app.has_permission('expenses.view_all'))))
  );

-- Expenses and everything hanging off them follow the expense's visibility.
create policy expenses_read on public.expenses for select to authenticated
  using (app.can_view_expense(organisation_id, employee_id, region_id, site_id));
create policy line_items_read on public.expense_line_items for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy invoices_read on public.invoices for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy documents_read on public.documents for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy extractions_read on public.document_extractions for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy approval_requests_read on public.approval_requests for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy approval_decisions_read on public.approval_decisions for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy payments_read on public.payments for select to authenticated
  using (exists (select 1 from public.expenses e where e.id = expense_id));
create policy duplicate_flags_read on public.duplicate_flags for select to authenticated
  using (
    organisation_id = (select app.current_org())
    and ((select app.has_permission('duplicates.review'))
         or exists (select 1 from public.expenses e where e.id = expense_id and e.employee_id = auth.uid()))
  );

create policy notifications_read on public.notifications for select to authenticated
  using (user_id = auth.uid() and organisation_id = (select app.current_org()));
create policy audit_read on public.audit_logs for select to authenticated
  using (organisation_id = (select app.current_org()) and (select app.has_permission('audit.view')));
