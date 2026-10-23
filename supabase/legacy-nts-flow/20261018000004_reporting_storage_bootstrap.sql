-- =============================================================================
-- NTS Flow — 0004 Reference data, provisioning, reporting, retention, storage, grants
-- Language: PostgreSQL (plpgsql)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Permissions and built-in roles
-- -----------------------------------------------------------------------------
insert into public.permissions (code, description) values
  ('expenses.create_own',     'Create, edit and submit own expenses'),
  ('expenses.view_own',       'View own expenses'),
  ('expenses.view_assigned',  'View expenses for assigned regions/sites (Area Manager)'),
  ('expenses.view_all',       'View every expense in the organisation'),
  ('expenses.approve',        'Review, approve, reject or request changes'),
  ('expenses.classify',       'Set accounting classification and VAT treatment'),
  ('expenses.correct',        'Make controlled corrections to submitted expenses'),
  ('expenses.archive',        'Archive completed expenses'),
  ('payments.record',         'Record, reverse and reconcile payments'),
  ('payments.view',           'View payment and invoice tracking'),
  ('duplicates.review',       'Review suspected duplicates'),
  ('users.manage',            'Invite and manage standard employees'),
  ('users.manage_privileged', 'Manage privileged users and grant any role'),
  ('categories.manage',       'Manage expense categories'),
  ('classifications.manage',  'Manage accounting classifications'),
  ('settings.manage',         'Manage application settings and approval rules'),
  ('reports.view',            'View reports and the Head Office dashboard'),
  ('reports.export',          'Export reports and evidence packages'),
  ('audit.view',              'View audit records'),
  ('retention.manage',        'Manage retention policies and lawful destruction')
on conflict (code) do nothing;

insert into public.roles (organisation_id, code, name, description, is_privileged, is_system, rank) values
  (null, 'super_admin',       'Super Admin',       'Full system access', true, true, 100),
  (null, 'head_office_admin', 'Head Office Admin', 'Company-wide monitoring, approvals and employee management', true, true, 50),
  (null, 'finance',           'Finance / Accounts','Financial review, approvals, payments and VAT', true, true, 40),
  (null, 'area_manager',      'Area Manager',      'Own expenses plus authorised regions/sites', false, true, 20),
  (null, 'employee',          'Employee',          'Record and track own expenses', false, true, 10)
on conflict do nothing;

insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r cross join public.permissions p
 where r.organisation_id is null and (
   r.code = 'super_admin'
   or (r.code = 'head_office_admin' and p.code in (
        'expenses.create_own', 'expenses.view_own', 'expenses.view_all', 'expenses.approve', 'expenses.archive',
        'payments.view', 'duplicates.review', 'users.manage', 'categories.manage', 'reports.view',
        'reports.export', 'audit.view'))
   or (r.code = 'finance' and p.code in (
        'expenses.create_own', 'expenses.view_own', 'expenses.view_all', 'expenses.approve', 'expenses.classify',
        'expenses.correct', 'payments.record', 'payments.view', 'duplicates.review', 'classifications.manage',
        'reports.view', 'reports.export', 'audit.view'))
   or (r.code = 'area_manager' and p.code in ('expenses.create_own', 'expenses.view_own', 'expenses.view_assigned'))
   or (r.code = 'employee' and p.code in ('expenses.create_own', 'expenses.view_own'))
 )
on conflict do nothing;

-- -----------------------------------------------------------------------------
-- Organisation provisioning (defaults that administrators can change later)
-- -----------------------------------------------------------------------------
create or replace function app.provision_organisation(p_name text, p_slug text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  insert into public.organisations (name, slug) values (trim(p_name), p_slug) returning id into v_org;
  insert into public.application_settings (organisation_id) values (v_org);
  insert into app.org_counters (organisation_id) values (v_org);

  insert into public.expense_categories (organisation_id, name, sort_order, is_other) values
    (v_org, 'Fuel & Vehicle', 10, false),
    (v_org, 'Travel & Accommodation', 20, false),
    (v_org, 'Tools & Equipment', 30, false),
    (v_org, 'Materials & Supplies', 40, false),
    (v_org, 'Repairs & Maintenance', 50, false),
    (v_org, 'Staff Expenses', 60, false),
    (v_org, 'Office & Administration', 70, false),
    (v_org, 'Subcontractors & Services', 80, false),
    (v_org, 'Other', 1000, true);

  -- Initial policy: one approval by Head Office, Finance or Super Admin, any amount.
  -- NTS administrators must review this (Settings > Approval rules) before go-live.
  insert into public.approval_rules (organisation_id, name, min_amount_minor, max_amount_minor,
                                     approver_role_codes, required_approvals, priority)
  values (v_org, 'Default — any amount', 0, null, array['super_admin', 'head_office_admin', 'finance'], 1, 100);

  -- Placeholder retention periods — MUST be confirmed with NTS's accountant/legal advisers.
  insert into public.retention_policies (organisation_id, record_type, retain_years, notes) values
    (v_org, 'expenses_and_documents', 6, 'Default placeholder; confirm with your accountant.'),
    (v_org, 'audit_logs', 7, 'Default placeholder; confirm with your accountant.'),
    (v_org, 'notifications', 2, 'Operational data only.');
  return v_org;
end $$;

-- First Super Admin. Callable only with the service-role key (scripts/bootstrap-admin.ts).
create or replace function public.bootstrap_super_admin(p_user_id uuid, p_email text, p_full_name text,
  p_org_name text, p_org_slug text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Bootstrap requires the service role' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.users where id = p_user_id and lower(email) = lower(p_email)) then
    raise exception 'Auth user not found' using errcode = 'P0002';
  end if;
  select id into v_org from public.organisations where slug = p_org_slug;
  if v_org is null then
    v_org := app.provision_organisation(p_org_name, p_org_slug);
  elsif exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                 where ur.organisation_id = v_org and r.code = 'super_admin') then
    raise exception 'This organisation already has a Super Admin; use the Employees screen instead'
      using errcode = 'P0001';
  end if;
  perform app.audit_context('bootstrap.super_admin');
  insert into public.user_profiles (id, organisation_id, full_name, email, status)
  values (p_user_id, v_org, trim(p_full_name), lower(trim(p_email)), 'invited')
  on conflict (id) do nothing;
  insert into public.user_roles (user_id, organisation_id, role_id)
  select p_user_id, v_org, id from public.roles where code = 'super_admin' and organisation_id is null;
  return v_org;
end $$;

-- -----------------------------------------------------------------------------
-- Reporting (SECURITY INVOKER: Row Level Security always applies)
-- -----------------------------------------------------------------------------
create or replace view public.expense_register with (security_invoker = true) as
select
  e.id, e.organisation_id, e.reference, e.reference_number,
  e.employee_id, up.full_name as employee_name, up.email as employee_email, up.status as employee_status,
  e.description, e.category_id, c.name as category_name, c.is_other as category_is_other,
  e.supplier_id, coalesce(s.name, e.supplier_name) as supplier_name, s.vat_number as supplier_vat_number,
  e.purchase_date, e.currency, e.amount_minor, e.net_minor, e.vat_minor, e.vat_rate,
  e.payment_method, e.paid_by,
  e.department_id, d.name as department_name, e.region_id, r.name as region_name, e.site_id, st.name as site_name,
  e.status, e.payment_status, e.amount_paid_minor,
  greatest(coalesce(e.amount_minor, 0) - e.amount_paid_minor, 0) as amount_outstanding_minor,
  e.accounting_classification_id, ac.code as classification_code, ac.name as classification_name,
  e.vat_reclaim_status, e.has_open_duplicate_flag,
  i.invoice_number, i.issue_date as invoice_issue_date, i.due_date as invoice_due_date,
  (i.id is not null) as is_invoice,
  -- Drafts the employee discarded (never decided) are excluded from registers and reports
  (e.status = 'archived' and e.approved_at is null and e.rejected_at is null) as is_discarded,
  e.submitted_at, e.decided_at, e.approved_at, e.rejected_at, e.reconciled_at, e.archived_at,
  e.created_at, e.updated_at,
  (select count(*) from public.documents doc where doc.expense_id = e.id) as document_count
from public.expenses e
join public.user_profiles up on up.id = e.employee_id
left join public.expense_categories c on c.id = e.category_id
left join public.suppliers s on s.id = e.supplier_id
left join public.departments d on d.id = e.department_id
left join public.regions r on r.id = e.region_id
left join public.sites st on st.id = e.site_id
left join public.accounting_classifications ac on ac.id = e.accounting_classification_id
left join public.invoices i on i.expense_id = e.id;

-- Filtered expense ids (RLS applies). Filters: employee_id, category_id, supplier_id, site_id,
-- region_id, status, payment_status, date_from, date_to (purchase date), q (free text), paid_by.
create or replace function public.filtered_expense_ids(p_filters jsonb)
returns setof uuid language sql stable security invoker set search_path = '' as $$
  select e.id from public.expenses e
   where e.submitted_at is not null
     and (p_filters ->> 'employee_id' is null or e.employee_id = (p_filters ->> 'employee_id')::uuid)
     and (p_filters ->> 'category_id' is null or e.category_id = (p_filters ->> 'category_id')::uuid)
     and (p_filters ->> 'supplier_id' is null or e.supplier_id = (p_filters ->> 'supplier_id')::uuid)
     and (p_filters ->> 'site_id' is null or e.site_id = (p_filters ->> 'site_id')::uuid)
     and (p_filters ->> 'region_id' is null or e.region_id = (p_filters ->> 'region_id')::uuid)
     and (p_filters ->> 'status' is null or e.status = (p_filters ->> 'status')::public.approval_status)
     and (p_filters ->> 'payment_status' is null or e.payment_status = (p_filters ->> 'payment_status')::public.payment_status)
     and (p_filters ->> 'paid_by' is null or e.paid_by = (p_filters ->> 'paid_by')::public.paid_by)
     and (p_filters ->> 'date_from' is null or e.purchase_date >= (p_filters ->> 'date_from')::date)
     and (p_filters ->> 'date_to' is null or e.purchase_date <= (p_filters ->> 'date_to')::date)
     and (p_filters ->> 'q' is null or e.reference ilike '%' || (p_filters ->> 'q') || '%'
          or e.description ilike '%' || (p_filters ->> 'q') || '%'
          or e.supplier_name ilike '%' || (p_filters ->> 'q') || '%')
     -- exclude drafts that were discarded without ever being decided
     and not (e.status = 'archived' and e.approved_at is null and e.rejected_at is null)
$$;

-- Head Office dashboard. All figures are computed from the database and respect RLS.
-- Paid figures come from the payments ledger; outstanding figures are approved-but-unpaid
-- amounts. Unpaid supplier invoices and paid expenditure are never combined.
create or replace function public.dashboard_summary(p_filters jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v jsonb;
begin
  if not app.has_permission('reports.view') then
    raise exception 'Permission denied (reports.view)' using errcode = '42501';
  end if;
  with f as (
    select e.* from public.expenses e where e.id in (select public.filtered_expense_ids(p_filters))
  ),
  ap as (select * from f where approved_at is not null)
  select jsonb_build_object(
    'recorded',  (select jsonb_build_object('count', count(*), 'amount_minor', coalesce(sum(amount_minor), 0)) from f),
    'approved',  (select jsonb_build_object('count', count(*), 'amount_minor', coalesce(sum(amount_minor), 0)) from ap),
    'rejected',  (select jsonb_build_object('count', count(*), 'amount_minor', coalesce(sum(amount_minor), 0)) from f where rejected_at is not null),
    'pending',   (select jsonb_build_object('count', count(*), 'amount_minor', coalesce(sum(amount_minor), 0)) from f
                   where status in ('submitted', 'under_review', 'changes_requested')),
    'paid',      (select jsonb_build_object('count', count(distinct p.expense_id), 'amount_minor', coalesce(sum(p.amount_minor), 0))
                    from public.payments p where p.expense_id in (select id from f)),
    'unpaid_supplier_invoices', (select jsonb_build_object('count', count(*),
                    'amount_minor', coalesce(sum(amount_minor - amount_paid_minor), 0)) from ap
                   where paid_by = 'company' and amount_paid_minor < amount_minor),
    'overdue_invoices', (select jsonb_build_object('count', count(*),
                    'amount_minor', coalesce(sum(ap.amount_minor - ap.amount_paid_minor), 0))
                    from ap join public.invoices i on i.expense_id = ap.id
                   where ap.amount_paid_minor < ap.amount_minor and i.due_date < (now() at time zone 'Europe/London')::date),
    'reimbursement_liabilities', (select jsonb_build_object('count', count(*),
                    'amount_minor', coalesce(sum(amount_minor - amount_paid_minor), 0)) from ap
                   where paid_by = 'employee' and amount_paid_minor < amount_minor),
    'open_duplicates', (select count(distinct df.expense_id) from public.duplicate_flags df where df.status = 'open'
                          and df.expense_id in (select id from f)),
    'monthly', (select coalesce(jsonb_agg(m order by m.month), '[]') from (
                  select to_char(date_trunc('month', purchase_date), 'YYYY-MM') as month,
                         sum(amount_minor) filter (where approved_at is not null) as approved_minor,
                         sum(amount_minor) filter (where status in ('submitted', 'under_review', 'changes_requested')) as pending_minor,
                         sum(amount_minor) as recorded_minor
                    from f where purchase_date is not null group by 1) m),
    'by_category', (select coalesce(jsonb_agg(x order by x.amount_minor desc), '[]') from (
                  select c.name, sum(f.amount_minor) as amount_minor, count(*) as count
                    from f left join public.expense_categories c on c.id = f.category_id group by c.name) x),
    'by_employee', (select coalesce(jsonb_agg(x order by x.amount_minor desc), '[]') from (
                  select up.id, up.full_name as name, sum(f.amount_minor) as amount_minor, count(*) as count
                    from f join public.user_profiles up on up.id = f.employee_id group by up.id, up.full_name) x),
    'by_site', (select coalesce(jsonb_agg(x order by x.amount_minor desc), '[]') from (
                  select coalesce(s.name, 'Unassigned') as name, sum(f.amount_minor) as amount_minor, count(*) as count
                    from f left join public.sites s on s.id = f.site_id group by 1) x),
    'by_region', (select coalesce(jsonb_agg(x order by x.amount_minor desc), '[]') from (
                  select coalesce(r.name, 'Unassigned') as name, sum(f.amount_minor) as amount_minor, count(*) as count
                    from f left join public.regions r on r.id = f.region_id group by 1) x),
    -- Expenses submitted by Area Managers plus expenses in regions/sites they manage
    'by_area_manager', (select coalesce(jsonb_agg(x order by x.amount_minor desc), '[]') from (
                  select up.full_name as name, sum(f.amount_minor) as amount_minor, count(*) as count
                    from public.user_profiles up
                    join public.user_roles ur on ur.user_id = up.id
                    join public.roles ro on ro.id = ur.role_id and ro.code = 'area_manager'
                    join f on f.employee_id = up.id
                      or exists (select 1 from public.user_assignments a where a.user_id = up.id and a.scope = 'manager'
                                   and (a.region_id = f.region_id or a.site_id = f.site_id))
                   group by up.id, up.full_name) x)
  ) into v;
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- Retention
-- -----------------------------------------------------------------------------
create or replace function app.financial_year_end(p_date date, p_month smallint, p_day smallint) returns date
language sql immutable as $$
  select (make_date(extract(year from p_date)::int
            - case when p_date < make_date(extract(year from p_date)::int, p_month, p_day) then 1 else 0 end,
          p_month, p_day) + interval '1 year' - interval '1 day')::date
$$;

-- Records whose retention period has ended (review list — nothing is deleted automatically).
create or replace function public.retention_candidates()
returns table (expense_id uuid, reference text, purchase_date date, financial_year_end date, retain_until date, status public.approval_status)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_permission('retention.manage');
  return query
  select e.id, e.reference, e.purchase_date, fy.fy_end, (fy.fy_end + make_interval(years => rp.retain_years))::date, e.status
    from public.expenses e
    join public.application_settings s on s.organisation_id = e.organisation_id
    join public.retention_policies rp on rp.organisation_id = e.organisation_id
         and rp.record_type = 'expenses_and_documents' and rp.is_active
    cross join lateral (select app.financial_year_end(coalesce(e.purchase_date, e.created_at::date),
                         s.financial_year_start_month, s.financial_year_start_day) as fy_end) fy
   where e.organisation_id = v_me.organisation_id
     and e.status in ('rejected', 'archived')
     and (fy.fy_end + make_interval(years => rp.retain_years))::date < (now() at time zone 'Europe/London')::date
   order by e.reference_number;
end $$;

-- Lawful destruction of an expense whose retention period has ended. Super Admin only.
-- Returns storage paths so the server can remove the files. A permanent audit entry
-- (with document hashes) is written; audit logs themselves are not deleted.
create or replace function public.purge_expense_records(p_expense_id uuid, p_reason text) returns text[]
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_paths text[]; v_hashes jsonb;
begin
  v_me := app.require_permission('retention.manage');
  if not app.has_permission('users.manage_privileged') then
    raise exception 'Only a Super Admin can destroy records' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 10 then
    raise exception 'A detailed reason is required' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.retention_candidates() rc where rc.expense_id = p_expense_id) then
    raise exception 'This record has not reached the end of its retention period' using errcode = 'P0001';
  end if;
  v_exp := app.lock_expense(p_expense_id);
  select coalesce(array_agg(storage_path), '{}'), coalesce(jsonb_agg(jsonb_build_object('file', original_filename, 'sha256', sha256)), '[]')
    into v_paths, v_hashes from public.documents where expense_id = v_exp.id;

  insert into public.audit_logs (organisation_id, actor_id, event, entity_type, entity_id, reason, before_data)
  values (v_exp.organisation_id, v_me.id, 'retention.purged', 'expenses', v_exp.id::text, trim(p_reason),
          jsonb_build_object('reference', v_exp.reference, 'amount_minor', v_exp.amount_minor,
                             'purchase_date', v_exp.purchase_date, 'documents', v_hashes));

  perform set_config('nts.retention_purge', 'on', true);
  perform app.audit_context('retention.purged', trim(p_reason));
  delete from public.notifications where expense_id = v_exp.id;
  delete from public.document_extractions where expense_id = v_exp.id;
  delete from public.documents where expense_id = v_exp.id;
  delete from public.duplicate_flags where expense_id = v_exp.id or matched_expense_id = v_exp.id;
  delete from public.approval_decisions where expense_id = v_exp.id;
  delete from public.approval_requests where expense_id = v_exp.id;
  delete from public.payments where expense_id = v_exp.id and reverses_payment_id is not null;
  delete from public.payments where expense_id = v_exp.id;
  delete from public.expense_line_items where expense_id = v_exp.id;
  delete from public.invoices where expense_id = v_exp.id;
  delete from public.expenses where id = v_exp.id;
  perform set_config('nts.retention_purge', '', true);
  return v_paths;
end $$;

-- -----------------------------------------------------------------------------
-- Private document storage
-- Path convention: {organisation_id}/{expense_id}/{random-uuid}.{ext}
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 52428800,
        array['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do update set public = false;

-- Upload only into the caller's own editable expense folder. No UPDATE/DELETE
-- policies exist, so originals can never be overwritten or removed by users.
create policy nts_documents_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select app.current_org())::text
    and (select app.has_permission('expenses.create_own'))
    and exists (select 1 from public.expenses e
                 where e.id::text = (storage.foldername(name))[2]
                   and e.employee_id = auth.uid()
                   and e.status in ('draft', 'changes_requested'))
  );

-- Read access mirrors expense visibility (RLS on public.expenses applies in the subquery).
create policy nts_documents_select on storage.objects for select to authenticated
  using (
    bucket_id = 'documents'
    and exists (select 1 from public.expenses e
                 where e.id::text = (storage.foldername(name))[2]
                   and e.organisation_id::text = (storage.foldername(name))[1])
  );

-- -----------------------------------------------------------------------------
-- Grants: least privilege. Reads via RLS; writes only via the functions above.
-- -----------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all tables in schema app from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
grant usage on schema public to authenticated;
grant usage on schema app to authenticated;
grant select on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant all on all tables in schema app to service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema app from public, anon, authenticated;

-- Helpers referenced by RLS policies must be executable by the API role.
grant execute on function app.current_org(), app.has_permission(text), app.jwt_aal(),
  app.manages_location(uuid, uuid), app.can_view_expense(uuid, uuid, uuid, uuid) to authenticated;

grant execute on function
  public.save_expense_draft(uuid, jsonb),
  public.register_document(uuid, text, text, text, bigint, text, integer, public.document_kind),
  public.record_extraction(uuid, public.extraction_status, text, text, jsonb, text),
  public.mark_extraction_applied(uuid),
  public.check_expense_duplicates(uuid),
  public.submit_expense(uuid, boolean),
  public.archive_draft(uuid),
  public.start_review(uuid),
  public.assign_reviewer(uuid, uuid),
  public.decide_expense(uuid, public.approval_decision_type, text),
  public.classify_expense(uuid, uuid, public.vat_reclaim_status, text),
  public.correct_expense(uuid, jsonb, text),
  public.record_payment(uuid, bigint, date, public.payment_method, text, text),
  public.reverse_payment(uuid, text),
  public.mark_reconciled(uuid),
  public.review_duplicate(uuid, public.duplicate_review_status, text),
  public.archive_expense(uuid, text),
  public.mark_notifications_read(uuid),
  public.touch_last_login(),
  public.update_own_profile(text, text),
  public.provision_invited_user(uuid, text, text, text[], text),
  public.set_user_roles(uuid, text[]),
  public.set_user_status(uuid, public.user_status),
  public.set_user_assignments(uuid, jsonb),
  public.upsert_category(uuid, text, text, integer, boolean),
  public.reorder_categories(uuid[]),
  public.upsert_classification(uuid, text, text, text, boolean),
  public.upsert_approval_rule(uuid, text, bigint, bigint, text[], smallint, integer, boolean),
  public.update_application_settings(jsonb),
  public.upsert_location(text, uuid, text, uuid, text, boolean),
  public.update_retention_policy(text, smallint, text),
  public.filtered_expense_ids(jsonb),
  public.dashboard_summary(jsonb),
  public.retention_candidates(),
  public.purge_expense_records(uuid, text)
to authenticated;

grant execute on function public.bootstrap_super_admin(uuid, text, text, text, text) to service_role;
