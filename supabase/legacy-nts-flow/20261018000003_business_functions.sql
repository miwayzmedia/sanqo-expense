-- =============================================================================
-- NTS Flow — 0003 Business functions (the only write path for the application)
-- Language: PostgreSQL (plpgsql)
--
-- Every function is SECURITY DEFINER with an empty search_path, performs its own
-- authorisation checks against the caller (auth.uid()) and runs atomically.
-- Errors use SQLSTATE P0001 (business rule) or 42501 (permission denied).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Internal helpers
-- -----------------------------------------------------------------------------
create or replace function app.audit_context(p_event text, p_reason text default null) returns void
language sql as $$
  select set_config('nts.audit_event', coalesce(p_event, ''), true),
         set_config('nts.audit_reason', coalesce(p_reason, ''), true);
$$;

-- Returns the caller's active profile or raises.
create or replace function app.require_active() returns public.user_profiles
language plpgsql stable security definer set search_path = '' as $$
declare v public.user_profiles;
begin
  select * into v from public.user_profiles where id = auth.uid();
  if v.id is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if v.status <> 'active' then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function app.require_permission(p_code text) returns public.user_profiles
language plpgsql stable security definer set search_path = '' as $$
declare v public.user_profiles;
begin
  v := app.require_active();
  if not app.has_permission(p_code) then
    raise exception 'Permission denied (%). Privileged roles require multi-factor authentication.', p_code
      using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function app.user_role_codes(p_user uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(r.code), '{}') from public.user_roles ur
    join public.roles r on r.id = ur.role_id where ur.user_id = p_user
$$;

create or replace function app.notify(p_org uuid, p_user uuid, p_type text, p_title text,
                                      p_body text, p_expense uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (organisation_id, user_id, type, title, body, expense_id)
  values (p_org, p_user, p_type, p_title, p_body, p_expense);
$$;

-- Notify every active holder of a permission (excluding one user, e.g. the submitter).
create or replace function app.notify_permission_holders(p_org uuid, p_permission text, p_type text,
  p_title text, p_body text, p_expense uuid, p_exclude uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (organisation_id, user_id, type, title, body, expense_id)
  select distinct p_org, up.id, p_type, p_title, p_body, p_expense
    from public.user_profiles up
    join public.user_roles ur on ur.user_id = up.id
    join public.role_permissions rp on rp.role_id = ur.role_id and rp.permission_code = p_permission
   where up.organisation_id = p_org and up.status = 'active' and up.id is distinct from p_exclude;
$$;

create or replace function app.upsert_supplier(p_org uuid, p_name text, p_vat text, p_address text, p_actor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_name text := nullif(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
begin
  if v_name is null then return null; end if;
  select id into v_id from public.suppliers
   where organisation_id = p_org and normalised_name = lower(v_name);
  if v_id is null then
    insert into public.suppliers (organisation_id, name, vat_number, address, created_by)
    values (p_org, v_name, nullif(trim(p_vat), ''), nullif(trim(p_address), ''), p_actor)
    returning id into v_id;
  else
    -- Fill in missing details only; never overwrite existing supplier data silently.
    update public.suppliers set
      vat_number = coalesce(vat_number, nullif(trim(p_vat), '')),
      address = coalesce(address, nullif(trim(p_address), ''))
     where id = v_id;
  end if;
  return v_id;
end $$;

-- Candidate duplicates for an expense (does not write anything).
create or replace function app.find_duplicates(p_expense uuid)
returns table (matched_expense_id uuid, reason public.duplicate_reason)
language sql stable security definer set search_path = '' as $$
  with me as (
    select e.*, s.duplicate_date_window_days as win
      from public.expenses e
      join public.application_settings s on s.organisation_id = e.organisation_id
     where e.id = p_expense
  ),
  others as (
    select o.* from public.expenses o, me
     where o.organisation_id = me.organisation_id and o.id <> me.id
       and o.submitted_at is not null             -- ignore other people's unsubmitted drafts
  )
  -- 1. Identical document file hashes (same file uploaded twice, any employee)
  select distinct o.id, 'same_document_hash'::public.duplicate_reason
    from others o
    join public.documents od on od.expense_id = o.id
    join public.documents md on md.sha256 = od.sha256
    join me on md.expense_id = me.id
  union
  -- 2. Same supplier and invoice/receipt number
  select distinct o.id, 'same_supplier_invoice_number'::public.duplicate_reason
    from me
    join public.invoices mi on mi.expense_id = me.id and mi.normalised_invoice_number is not null
    join public.invoices oi on oi.organisation_id = me.organisation_id
                           and oi.normalised_invoice_number = mi.normalised_invoice_number
                           and oi.expense_id <> me.id
    join others o on o.id = oi.expense_id
   where coalesce(o.supplier_id::text, lower(o.supplier_name)) = coalesce(me.supplier_id::text, lower(me.supplier_name))
  union
  -- 3. Same supplier, date (within the configured window) and amount
  select distinct o.id, 'same_supplier_date_amount'::public.duplicate_reason
    from me
    join others o on o.amount_minor = me.amount_minor
                 and o.currency = me.currency
                 and abs(o.purchase_date - me.purchase_date) <= me.win
                 and coalesce(o.supplier_id::text, lower(o.supplier_name)) = coalesce(me.supplier_id::text, lower(me.supplier_name))
   where me.amount_minor is not null and me.purchase_date is not null
     and (me.supplier_id is not null or me.supplier_name is not null)
$$;

create or replace function app.detect_duplicates(p_expense uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  insert into public.duplicate_flags (organisation_id, expense_id, matched_expense_id, reason)
  select e.organisation_id, p_expense, d.matched_expense_id, d.reason
    from app.find_duplicates(p_expense) d
    join public.expenses e on e.id = p_expense
  on conflict (expense_id, matched_expense_id, reason) do nothing;
  get diagnostics v_count = row_count;
  update public.expenses e set has_open_duplicate_flag = exists (
    select 1 from public.duplicate_flags f where f.expense_id = e.id and f.status = 'open')
   where e.id = p_expense;
  return v_count;
end $$;

-- Derive payment status from the append-only payments ledger.
create or replace function app.recompute_payment_status(p_expense uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_paid bigint; v_amount bigint; v_current public.payment_status;
begin
  select coalesce(sum(amount_minor), 0) into v_paid from public.payments where expense_id = p_expense;
  select amount_minor, payment_status into v_amount, v_current from public.expenses where id = p_expense for update;
  if v_paid < 0 or v_paid > coalesce(v_amount, 0) then
    raise exception 'Payments would exceed the expense amount' using errcode = 'P0001';
  end if;
  update public.expenses set
    amount_paid_minor = v_paid,
    payment_status = case
      when v_paid = 0 then 'unpaid'
      when v_paid < v_amount then 'partially_paid'
      when v_current = 'reconciled' then 'reconciled'
      else 'paid' end::public.payment_status,
    reconciled_at = case when v_paid = v_amount and v_current = 'reconciled' then reconciled_at else null end
   where id = p_expense;
end $$;

-- Fetch an expense in the caller's organisation, locked for update.
create or replace function app.lock_expense(p_expense uuid) returns public.expenses
language plpgsql security definer set search_path = '' as $$
declare v public.expenses;
begin
  select * into v from public.expenses where id = p_expense and organisation_id = app.current_org() for update;
  if v.id is null then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- Employee: drafts, documents, submission
-- -----------------------------------------------------------------------------

-- Create or update a draft (or an expense returned for changes) owned by the caller.
-- p_data keys: description, category_id, supplier_name, supplier_vat_number, supplier_address,
-- purchase_date, currency, amount_minor, net_minor, vat_minor, vat_rate, payment_method, paid_by,
-- department_id, region_id, site_id, is_invoice, invoice_number, invoice_issue_date,
-- invoice_due_date, line_items[{description, quantity, net_minor, vat_minor, gross_minor}]
create or replace function public.save_expense_draft(p_expense_id uuid, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles;
  v_exp public.expenses;
  v_id uuid;
  v_supplier uuid;
  v_category uuid := nullif(p_data ->> 'category_id', '')::uuid;
  v_site uuid := nullif(p_data ->> 'site_id', '')::uuid;
  v_region uuid := nullif(p_data ->> 'region_id', '')::uuid;
  v_dept uuid := nullif(p_data ->> 'department_id', '')::uuid;
  v_item jsonb;
  v_pos integer := 0;
begin
  v_me := app.require_permission('expenses.create_own');

  if v_category is not null and not exists (select 1 from public.expense_categories
      where id = v_category and organisation_id = v_me.organisation_id and is_active) then
    raise exception 'Please choose an active category' using errcode = 'P0001';
  end if;
  if v_site is not null and not exists (select 1 from public.sites where id = v_site and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown site' using errcode = 'P0001';
  end if;
  if v_region is not null and not exists (select 1 from public.regions where id = v_region and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown region' using errcode = 'P0001';
  end if;
  if v_dept is not null and not exists (select 1 from public.departments where id = v_dept and organisation_id = v_me.organisation_id) then
    raise exception 'Unknown department' using errcode = 'P0001';
  end if;
  -- A site implies its region
  if v_site is not null and v_region is null then
    select region_id into v_region from public.sites where id = v_site;
  end if;

  v_supplier := app.upsert_supplier(v_me.organisation_id, p_data ->> 'supplier_name',
                  p_data ->> 'supplier_vat_number', p_data ->> 'supplier_address', v_me.id);

  if p_expense_id is null then
    perform app.audit_context('expense.draft_created');
    insert into public.expenses (organisation_id, employee_id, created_by, description)
    values (v_me.organisation_id, v_me.id, v_me.id, '')
    returning id into v_id;
  else
    v_exp := app.lock_expense(p_expense_id);
    if v_exp.employee_id <> v_me.id then
      raise exception 'You can only edit your own expenses' using errcode = '42501';
    end if;
    if v_exp.status not in ('draft', 'changes_requested') then
      raise exception 'This expense can no longer be edited (status: %)', v_exp.status using errcode = 'P0001';
    end if;
    v_id := v_exp.id;
    perform app.audit_context('expense.draft_updated');
  end if;

  update public.expenses set
    description = left(coalesce(p_data ->> 'description', ''), 2000),
    category_id = v_category,
    supplier_id = v_supplier,
    supplier_name = nullif(trim(p_data ->> 'supplier_name'), ''),
    purchase_date = nullif(p_data ->> 'purchase_date', '')::date,
    currency = upper(coalesce(nullif(p_data ->> 'currency', ''), 'GBP')),
    amount_minor = nullif(p_data ->> 'amount_minor', '')::bigint,
    net_minor = nullif(p_data ->> 'net_minor', '')::bigint,
    vat_minor = nullif(p_data ->> 'vat_minor', '')::bigint,
    vat_rate = nullif(p_data ->> 'vat_rate', '')::numeric,
    payment_method = coalesce(nullif(p_data ->> 'payment_method', ''), 'unknown')::public.payment_method,
    paid_by = nullif(p_data ->> 'paid_by', '')::public.paid_by,
    department_id = v_dept,
    region_id = v_region,
    site_id = v_site,
    employee_confirmed_at = null   -- any edit requires fresh confirmation
   where id = v_id;

  -- Invoice details (one per expense)
  if coalesce((p_data ->> 'is_invoice')::boolean, false) then
    insert into public.invoices (organisation_id, expense_id, supplier_id, invoice_number, issue_date, due_date)
    values (v_me.organisation_id, v_id, v_supplier, nullif(trim(p_data ->> 'invoice_number'), ''),
            nullif(p_data ->> 'invoice_issue_date', '')::date, nullif(p_data ->> 'invoice_due_date', '')::date)
    on conflict (expense_id) do update set
      supplier_id = excluded.supplier_id, invoice_number = excluded.invoice_number,
      issue_date = excluded.issue_date, due_date = excluded.due_date;
  else
    delete from public.invoices where expense_id = v_id;
  end if;

  -- Line items are a breakdown only (never separate transactions)
  if p_data ? 'line_items' then
    delete from public.expense_line_items where expense_id = v_id;
    for v_item in select * from jsonb_array_elements(coalesce(p_data -> 'line_items', '[]'::jsonb)) loop
      v_pos := v_pos + 1;
      exit when v_pos > 200;
      continue when nullif(trim(v_item ->> 'description'), '') is null;
      insert into public.expense_line_items (organisation_id, expense_id, position, description, quantity,
                                             net_minor, vat_minor, gross_minor)
      values (v_me.organisation_id, v_id, v_pos, left(trim(v_item ->> 'description'), 500),
              nullif(v_item ->> 'quantity', '')::numeric, nullif(v_item ->> 'net_minor', '')::bigint,
              nullif(v_item ->> 'vat_minor', '')::bigint, nullif(v_item ->> 'gross_minor', '')::bigint);
    end loop;
  end if;

  return v_id;
end $$;

-- Register an uploaded (already server-validated) document against the caller's editable expense.
create or replace function public.register_document(p_expense_id uuid, p_storage_path text, p_filename text,
  p_mime text, p_size bigint, p_sha256 text, p_page_count integer, p_kind public.document_kind)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_id uuid; v_max integer;
begin
  v_me := app.require_permission('expenses.create_own');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.employee_id <> v_me.id then
    raise exception 'You can only attach documents to your own expenses' using errcode = '42501';
  end if;
  if v_exp.status not in ('draft', 'changes_requested') then
    raise exception 'Documents can only be added while the expense is being edited' using errcode = 'P0001';
  end if;
  select max_upload_mb into v_max from public.application_settings where organisation_id = v_me.organisation_id;
  if p_size > v_max::bigint * 1024 * 1024 then
    raise exception 'File is larger than the % MB limit', v_max using errcode = 'P0001';
  end if;
  if p_storage_path not like v_exp.organisation_id::text || '/' || v_exp.id::text || '/%' then
    raise exception 'Invalid storage path' using errcode = '42501';
  end if;
  if (select count(*) from public.documents where expense_id = v_exp.id) >= 10 then
    raise exception 'A maximum of 10 documents can be attached to one expense' using errcode = 'P0001';
  end if;
  perform app.audit_context('document.uploaded');
  insert into public.documents (organisation_id, expense_id, uploaded_by, storage_path, original_filename,
                                mime_type, size_bytes, sha256, page_count, kind)
  values (v_exp.organisation_id, v_exp.id, v_me.id, p_storage_path, left(p_filename, 255),
          p_mime, p_size, lower(p_sha256), p_page_count, coalesce(p_kind, 'receipt'))
  returning id into v_id;
  update public.expenses set employee_confirmed_at = null where id = v_exp.id;
  return v_id;
end $$;

-- Record the outcome of a server-side AI extraction run.
create or replace function public.record_extraction(p_document_id uuid, p_status public.extraction_status,
  p_provider text, p_model text, p_result jsonb, p_error text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_doc public.documents; v_id uuid;
begin
  v_me := app.require_permission('expenses.create_own');
  select * into v_doc from public.documents where id = p_document_id and organisation_id = v_me.organisation_id;
  if v_doc.id is null or not exists (select 1 from public.expenses where id = v_doc.expense_id and employee_id = v_me.id) then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  insert into public.document_extractions (organisation_id, document_id, expense_id, status, provider, model,
                                           result, error_message, requested_by, completed_at)
  values (v_doc.organisation_id, v_doc.id, v_doc.expense_id, p_status, left(p_provider, 60), left(p_model, 120),
          p_result, left(p_error, 1000), v_me.id, case when p_status = 'pending' then null else now() end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.mark_extraction_applied(p_extraction_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_active();
  update public.document_extractions x set applied_at = now()
   where x.id = p_extraction_id and x.requested_by = v_me.id and x.applied_at is null;
end $$;

-- Duplicate warning before submission. Employees only see the reason (and the
-- reference when the match is their own expense); reviewers see full detail.
create or replace function public.check_expense_duplicates(p_expense_id uuid)
returns table (reason public.duplicate_reason, matched_reference text, matched_is_own boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_reviewer boolean;
begin
  v_me := app.require_active();
  select * into v_exp from public.expenses where id = p_expense_id and organisation_id = v_me.organisation_id;
  if v_exp.id is null or not app.can_view_expense(v_exp.organisation_id, v_exp.employee_id, v_exp.region_id, v_exp.site_id) then
    raise exception 'Expense not found' using errcode = 'P0002';
  end if;
  v_reviewer := app.has_permission('duplicates.review');
  return query
    select d.reason,
           case when v_reviewer or o.employee_id = v_me.id then o.reference else null end,
           o.employee_id = v_me.id
      from app.find_duplicates(p_expense_id) d
      join public.expenses o on o.id = d.matched_expense_id;
end $$;

-- Submit an expense for approval. Enforces the compulsory-document rule.
create or replace function public.submit_expense(p_expense_id uuid, p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles;
  v_exp public.expenses;
  v_rule public.approval_rules;
  v_round smallint;
  v_dupes integer;
begin
  v_me := app.require_permission('expenses.create_own');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.employee_id <> v_me.id then
    raise exception 'You can only submit your own expenses' using errcode = '42501';
  end if;
  if v_exp.status not in ('draft', 'changes_requested') then
    raise exception 'This expense has already been submitted' using errcode = 'P0001';
  end if;
  if not coalesce(p_confirmed, false) then
    raise exception 'Please confirm the details are correct before submitting' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.documents where expense_id = v_exp.id) then
    raise exception 'A receipt or invoice must be attached before this expense can be submitted' using errcode = 'P0001';
  end if;
  if length(trim(v_exp.description)) = 0 then
    raise exception 'Please describe what the expense was for' using errcode = 'P0001';
  end if;
  if v_exp.amount_minor is null or v_exp.amount_minor <= 0 then
    raise exception 'Please enter the amount' using errcode = 'P0001';
  end if;
  if v_exp.category_id is null or not exists (select 1 from public.expense_categories where id = v_exp.category_id and is_active) then
    raise exception 'Please choose a category' using errcode = 'P0001';
  end if;
  if v_exp.purchase_date is null then
    raise exception 'Please enter the purchase date' using errcode = 'P0001';
  end if;
  if v_exp.purchase_date > (now() at time zone 'Europe/London')::date + 1 then
    raise exception 'The purchase date cannot be in the future' using errcode = 'P0001';
  end if;
  if v_exp.paid_by is null then
    raise exception 'Please say whether you or the company paid' using errcode = 'P0001';
  end if;
  if v_exp.net_minor is not null and v_exp.vat_minor is not null
     and v_exp.net_minor + v_exp.vat_minor <> v_exp.amount_minor then
    raise exception 'Net amount plus VAT must equal the total amount' using errcode = 'P0001';
  end if;

  select * into v_rule from public.approval_rules r
   where r.organisation_id = v_exp.organisation_id and r.is_active
     and v_exp.amount_minor >= r.min_amount_minor
     and (r.max_amount_minor is null or v_exp.amount_minor < r.max_amount_minor)
   order by r.priority, r.min_amount_minor desc limit 1;
  if v_rule.id is null then
    raise exception 'No approval rule covers this amount. Please contact Head Office.' using errcode = 'P0001';
  end if;

  perform app.audit_context('expense.submitted');
  update public.expenses set status = 'submitted', submitted_at = now(), employee_confirmed_at = now(),
         decided_at = null
   where id = v_exp.id;

  select coalesce(max(round), 0) + 1 into v_round from public.approval_requests where expense_id = v_exp.id;
  insert into public.approval_requests (organisation_id, expense_id, round, rule_id, required_approvals, approver_role_codes)
  values (v_exp.organisation_id, v_exp.id, v_round, v_rule.id, v_rule.required_approvals, v_rule.approver_role_codes);

  v_dupes := app.detect_duplicates(v_exp.id);

  perform app.notify_permission_holders(v_exp.organisation_id, 'expenses.approve', 'expense.submitted',
    'New expense ' || v_exp.reference || ' submitted',
    v_me.full_name || ' submitted ' || v_exp.reference || case when v_dupes > 0 then ' (possible duplicate)' else '' end,
    v_exp.id, v_me.id);

  return jsonb_build_object('reference', v_exp.reference, 'possible_duplicates', v_dupes, 'round', v_round);
end $$;

-- Employees can archive (discard) their own unsubmitted drafts. Nothing is deleted.
create or replace function public.archive_draft(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses;
begin
  v_me := app.require_active();
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.employee_id <> v_me.id then
    raise exception 'You can only discard your own drafts' using errcode = '42501';
  end if;
  if v_exp.status not in ('draft', 'changes_requested') then
    raise exception 'Only drafts can be discarded' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.draft_discarded');
  update public.expenses set status = 'archived', archived_at = now() where id = v_exp.id;
end $$;

-- -----------------------------------------------------------------------------
-- Approvals
-- -----------------------------------------------------------------------------
create or replace function app.assert_can_review(v_me public.user_profiles, v_exp public.expenses)
returns public.approval_requests language plpgsql security definer set search_path = '' as $$
declare v_req public.approval_requests;
begin
  if v_exp.employee_id = v_me.id then
    raise exception 'You cannot review or approve your own expense' using errcode = '42501';
  end if;
  select * into v_req from public.approval_requests where expense_id = v_exp.id and is_open for update;
  if v_req.id is null then
    raise exception 'This expense is not awaiting approval' using errcode = 'P0001';
  end if;
  if not (app.user_role_codes(v_me.id) && v_req.approver_role_codes) then
    raise exception 'Your role cannot approve expenses under this approval rule' using errcode = '42501';
  end if;
  return v_req;
end $$;

create or replace function public.start_review(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_req public.approval_requests;
begin
  v_me := app.require_permission('expenses.approve');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.status <> 'submitted' then
    raise exception 'Only newly submitted expenses can be moved to review' using errcode = 'P0001';
  end if;
  v_req := app.assert_can_review(v_me, v_exp);
  perform app.audit_context('expense.review_started');
  insert into public.approval_decisions (organisation_id, approval_request_id, expense_id, decided_by, decision)
  values (v_exp.organisation_id, v_req.id, v_exp.id, v_me.id, 'under_review');
  update public.approval_requests set assigned_to = coalesce(assigned_to, v_me.id) where id = v_req.id;
  update public.expenses set status = 'under_review' where id = v_exp.id;
end $$;

create or replace function public.assign_reviewer(p_expense_id uuid, p_reviewer uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_req public.approval_requests;
begin
  v_me := app.require_permission('expenses.approve');
  v_exp := app.lock_expense(p_expense_id);
  select * into v_req from public.approval_requests where expense_id = v_exp.id and is_open for update;
  if v_req.id is null then
    raise exception 'This expense is not awaiting approval' using errcode = 'P0001';
  end if;
  if p_reviewer = v_exp.employee_id then
    raise exception 'An employee cannot review their own expense' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.user_profiles up where up.id = p_reviewer
                   and up.organisation_id = v_exp.organisation_id and up.status = 'active')
     or not (app.user_role_codes(p_reviewer) && v_req.approver_role_codes) then
    raise exception 'That person cannot approve this expense' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.reviewer_assigned');
  update public.approval_requests set assigned_to = p_reviewer where id = v_req.id;
  perform app.notify(v_exp.organisation_id, p_reviewer, 'expense.assigned',
    'Expense ' || v_exp.reference || ' assigned to you', 'Please review this expense.', v_exp.id);
end $$;

create or replace function public.decide_expense(p_expense_id uuid, p_decision public.approval_decision_type, p_comment text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles; v_exp public.expenses; v_req public.approval_requests;
  v_approvals integer; v_status public.approval_status;
begin
  v_me := app.require_permission('expenses.approve');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.status not in ('submitted', 'under_review') then
    raise exception 'This expense is not awaiting a decision (status: %)', v_exp.status using errcode = 'P0001';
  end if;
  v_req := app.assert_can_review(v_me, v_exp);
  if p_decision = 'under_review' then
    raise exception 'Use start_review to move an expense to review' using errcode = 'P0001';
  end if;
  if p_decision in ('rejected', 'changes_requested') and length(trim(coalesce(p_comment, ''))) = 0 then
    raise exception 'Please give a reason' using errcode = 'P0001';
  end if;
  if p_decision = 'approved' and exists (select 1 from public.approval_decisions
      where approval_request_id = v_req.id and decided_by = v_me.id and decision = 'approved') then
    raise exception 'You have already approved this expense' using errcode = 'P0001';
  end if;

  perform app.audit_context('expense.' || p_decision::text, nullif(trim(p_comment), ''));
  insert into public.approval_decisions (organisation_id, approval_request_id, expense_id, decided_by, decision, comment)
  values (v_exp.organisation_id, v_req.id, v_exp.id, v_me.id, p_decision, nullif(trim(p_comment), ''));

  if p_decision = 'approved' then
    select count(distinct decided_by) into v_approvals from public.approval_decisions
     where approval_request_id = v_req.id and decision = 'approved';
    if v_approvals >= v_req.required_approvals then
      v_status := 'approved';
    else
      v_status := 'under_review';
    end if;
  else
    v_status := p_decision::text::public.approval_status;
  end if;

  update public.expenses set status = v_status,
         decided_at = case when v_status in ('approved', 'rejected', 'changes_requested') then now() else decided_at end,
         approved_at = case when v_status = 'approved' then now() else approved_at end,
         rejected_at = case when v_status = 'rejected' then now() else rejected_at end
   where id = v_exp.id;
  if v_status in ('approved', 'rejected', 'changes_requested') then
    update public.approval_requests set is_open = false, closed_at = now() where id = v_req.id;
    perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.' || v_status::text,
      case v_status when 'approved' then 'Expense ' || v_exp.reference || ' approved'
                    when 'rejected' then 'Expense ' || v_exp.reference || ' rejected'
                    else 'Changes requested on ' || v_exp.reference end,
      nullif(trim(p_comment), ''), v_exp.id);
  end if;
  return jsonb_build_object('status', v_status, 'approvals', coalesce(v_approvals, 0),
                            'required', v_req.required_approvals);
end $$;

-- -----------------------------------------------------------------------------
-- Finance: classification, corrections, payments
-- -----------------------------------------------------------------------------
create or replace function public.classify_expense(p_expense_id uuid, p_classification_id uuid,
  p_vat_reclaim_status public.vat_reclaim_status, p_finance_notes text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses;
begin
  v_me := app.require_permission('expenses.classify');
  v_exp := app.lock_expense(p_expense_id);
  if p_classification_id is not null and not exists (select 1 from public.accounting_classifications
      where id = p_classification_id and organisation_id = v_exp.organisation_id) then
    raise exception 'Unknown accounting classification' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.classified');
  update public.expenses set accounting_classification_id = p_classification_id,
         vat_reclaim_status = coalesce(p_vat_reclaim_status, 'not_assessed'),
         finance_notes = left(nullif(trim(p_finance_notes), ''), 2000)
   where id = v_exp.id;
end $$;

-- Controlled correction of a submitted/approved expense. Original description is never changed.
-- Amount corrections on approved expenses send the expense back for re-approval.
create or replace function public.correct_expense(p_expense_id uuid, p_changes jsonb, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles; v_exp public.expenses; v_rule public.approval_rules;
  v_new_amount bigint; v_round smallint; v_supplier uuid;
  v_allowed text[] := array['category_id','supplier_name','purchase_date','amount_minor','net_minor','vat_minor',
                            'vat_rate','payment_method','paid_by','site_id','region_id','department_id'];
  v_key text;
begin
  v_me := app.require_permission('expenses.correct');
  v_exp := app.lock_expense(p_expense_id);
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'A correction reason is required' using errcode = 'P0001';
  end if;
  if v_exp.employee_id = v_me.id then
    raise exception 'You cannot correct your own expense' using errcode = '42501';
  end if;
  if v_exp.status not in ('submitted', 'under_review', 'approved') then
    raise exception 'Only submitted or approved expenses can be corrected' using errcode = 'P0001';
  end if;
  for v_key in select jsonb_object_keys(p_changes) loop
    if not v_key = any(v_allowed) then
      raise exception 'Field % cannot be corrected', v_key using errcode = 'P0001';
    end if;
  end loop;
  v_new_amount := coalesce(nullif(p_changes ->> 'amount_minor', '')::bigint, v_exp.amount_minor);
  if v_new_amount <> v_exp.amount_minor and v_exp.amount_paid_minor > 0 then
    raise exception 'Reverse recorded payments before correcting the amount' using errcode = 'P0001';
  end if;
  if p_changes ? 'paid_by' and v_exp.amount_paid_minor > 0 then
    raise exception 'Reverse recorded payments before changing who paid' using errcode = 'P0001';
  end if;
  if p_changes ? 'supplier_name' then
    v_supplier := app.upsert_supplier(v_exp.organisation_id, p_changes ->> 'supplier_name', null, null, v_me.id);
  else
    v_supplier := v_exp.supplier_id;
  end if;

  perform set_config('nts.correction', 'on', true);
  perform app.audit_context('expense.corrected', trim(p_reason));
  update public.expenses set
    category_id = case when p_changes ? 'category_id' then (p_changes ->> 'category_id')::uuid else category_id end,
    supplier_name = case when p_changes ? 'supplier_name' then nullif(trim(p_changes ->> 'supplier_name'), '') else supplier_name end,
    supplier_id = v_supplier,
    purchase_date = case when p_changes ? 'purchase_date' then (p_changes ->> 'purchase_date')::date else purchase_date end,
    amount_minor = v_new_amount,
    net_minor = case when p_changes ? 'net_minor' then nullif(p_changes ->> 'net_minor', '')::bigint else net_minor end,
    vat_minor = case when p_changes ? 'vat_minor' then nullif(p_changes ->> 'vat_minor', '')::bigint else vat_minor end,
    vat_rate = case when p_changes ? 'vat_rate' then nullif(p_changes ->> 'vat_rate', '')::numeric else vat_rate end,
    payment_method = case when p_changes ? 'payment_method' then (p_changes ->> 'payment_method')::public.payment_method else payment_method end,
    paid_by = case when p_changes ? 'paid_by' then (p_changes ->> 'paid_by')::public.paid_by else paid_by end,
    site_id = case when p_changes ? 'site_id' then nullif(p_changes ->> 'site_id', '')::uuid else site_id end,
    region_id = case when p_changes ? 'region_id' then nullif(p_changes ->> 'region_id', '')::uuid else region_id end,
    department_id = case when p_changes ? 'department_id' then nullif(p_changes ->> 'department_id', '')::uuid else department_id end
   where id = v_exp.id;

  -- Approved amount changed: return for re-approval under the matching rule.
  if v_exp.status = 'approved' and v_new_amount <> v_exp.amount_minor then
    select * into v_rule from public.approval_rules r
     where r.organisation_id = v_exp.organisation_id and r.is_active
       and v_new_amount >= r.min_amount_minor and (r.max_amount_minor is null or v_new_amount < r.max_amount_minor)
     order by r.priority, r.min_amount_minor desc limit 1;
    if v_rule.id is null then
      raise exception 'No approval rule covers the corrected amount' using errcode = 'P0001';
    end if;
    update public.expenses set status = 'under_review', decided_at = null, approved_at = null where id = v_exp.id;
    select coalesce(max(round), 0) + 1 into v_round from public.approval_requests where expense_id = v_exp.id;
    insert into public.approval_requests (organisation_id, expense_id, round, rule_id, required_approvals, approver_role_codes)
    values (v_exp.organisation_id, v_exp.id, v_round, v_rule.id, v_rule.required_approvals, v_rule.approver_role_codes);
  end if;
  perform set_config('nts.correction', '', true);
  perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.corrected',
    'Expense ' || v_exp.reference || ' was corrected', trim(p_reason), v_exp.id);
end $$;

create or replace function public.record_payment(p_expense_id uuid, p_amount_minor bigint, p_paid_on date,
  p_method public.payment_method, p_reference text, p_notes text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_id uuid; v_require boolean;
begin
  v_me := app.require_permission('payments.record');
  v_exp := app.lock_expense(p_expense_id);
  select require_approval_before_payment into v_require from public.application_settings
   where organisation_id = v_exp.organisation_id;
  if v_require and v_exp.status <> 'approved' then
    raise exception 'Only approved expenses can be paid' using errcode = 'P0001';
  end if;
  if v_exp.status in ('draft', 'rejected', 'archived', 'changes_requested') then
    raise exception 'Payments cannot be recorded for an expense with status %', v_exp.status using errcode = 'P0001';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'Payment amount must be greater than zero' using errcode = 'P0001';
  end if;
  if v_exp.amount_paid_minor + p_amount_minor > v_exp.amount_minor then
    raise exception 'Payment exceeds the outstanding amount (% pence outstanding)',
      v_exp.amount_minor - v_exp.amount_paid_minor using errcode = 'P0001';
  end if;
  if p_paid_on is null or p_paid_on > (now() at time zone 'Europe/London')::date + 1 then
    raise exception 'Please enter a valid payment date' using errcode = 'P0001';
  end if;
  perform app.audit_context('payment.recorded');
  insert into public.payments (organisation_id, expense_id, amount_minor, currency, paid_on, method, payee,
                               reference, notes, recorded_by)
  values (v_exp.organisation_id, v_exp.id, p_amount_minor, v_exp.currency, p_paid_on, p_method,
          case when v_exp.paid_by = 'employee' then 'employee' else 'supplier' end::public.payee_type,
          nullif(trim(p_reference), ''), nullif(trim(p_notes), ''), v_me.id)
  returning id into v_id;
  perform app.recompute_payment_status(v_exp.id);
  if v_exp.paid_by = 'employee' then
    perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.reimbursed',
      'Reimbursement recorded for ' || v_exp.reference, null, v_exp.id);
  end if;
  return v_id;
end $$;

create or replace function public.reverse_payment(p_payment_id uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_pay public.payments; v_exp public.expenses; v_id uuid;
begin
  v_me := app.require_permission('payments.record');
  select * into v_pay from public.payments where id = p_payment_id and organisation_id = v_me.organisation_id;
  if v_pay.id is null then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  if v_pay.amount_minor < 0 then
    raise exception 'A reversal cannot itself be reversed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.payments where reverses_payment_id = v_pay.id) then
    raise exception 'This payment has already been reversed' using errcode = 'P0001';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'A reversal reason is required' using errcode = 'P0001';
  end if;
  v_exp := app.lock_expense(v_pay.expense_id);
  perform app.audit_context('payment.reversed', trim(p_reason));
  insert into public.payments (organisation_id, expense_id, amount_minor, currency, paid_on, method, payee,
                               reference, notes, reverses_payment_id, recorded_by)
  values (v_pay.organisation_id, v_pay.expense_id, -v_pay.amount_minor, v_pay.currency,
          (now() at time zone 'Europe/London')::date, v_pay.method, v_pay.payee, v_pay.reference,
          'Reversal: ' || trim(p_reason), v_pay.id, v_me.id)
  returning id into v_id;
  perform app.recompute_payment_status(v_pay.expense_id);
  return v_id;
end $$;

create or replace function public.mark_reconciled(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses;
begin
  v_me := app.require_permission('payments.record');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.payment_status <> 'paid' then
    raise exception 'Only fully paid expenses can be reconciled' using errcode = 'P0001';
  end if;
  perform app.audit_context('payment.reconciled');
  update public.expenses set payment_status = 'reconciled', reconciled_at = now() where id = v_exp.id;
end $$;

-- -----------------------------------------------------------------------------
-- Duplicates, archive, notifications
-- -----------------------------------------------------------------------------
create or replace function public.review_duplicate(p_flag_id uuid, p_status public.duplicate_review_status, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_flag public.duplicate_flags;
begin
  v_me := app.require_permission('duplicates.review');
  select * into v_flag from public.duplicate_flags where id = p_flag_id and organisation_id = v_me.organisation_id for update;
  if v_flag.id is null then
    raise exception 'Duplicate flag not found' using errcode = 'P0002';
  end if;
  if p_status = 'open' then
    raise exception 'Choose confirmed duplicate or not a duplicate' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.expenses where id = v_flag.expense_id and employee_id = v_me.id) then
    raise exception 'You cannot review duplicates on your own expense' using errcode = '42501';
  end if;
  perform app.audit_context('duplicate.reviewed', nullif(trim(p_note), ''));
  update public.duplicate_flags set status = p_status, reviewed_by = v_me.id, reviewed_at = now(),
         review_note = nullif(trim(p_note), '') where id = v_flag.id;
  update public.expenses e set has_open_duplicate_flag = exists (
    select 1 from public.duplicate_flags f where f.expense_id = e.id and f.status = 'open')
   where e.id = v_flag.expense_id;
end $$;

create or replace function public.archive_expense(p_expense_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses;
begin
  v_me := app.require_permission('expenses.archive');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.status not in ('approved', 'rejected') then
    raise exception 'Only approved or rejected expenses can be archived' using errcode = 'P0001';
  end if;
  if v_exp.status = 'approved' and v_exp.payment_status not in ('paid', 'reconciled') then
    raise exception 'Approved expenses must be fully paid before archiving' using errcode = 'P0001';
  end if;
  perform app.audit_context('expense.archived', nullif(trim(p_reason), ''));
  update public.expenses set status = 'archived', archived_at = now() where id = v_exp.id;
end $$;

create or replace function public.mark_notifications_read(p_notification_id uuid default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_active();
  update public.notifications set read_at = now()
   where user_id = auth.uid() and read_at is null
     and (p_notification_id is null or id = p_notification_id);
end $$;

create or replace function public.touch_last_login() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.user_profiles set last_login_at = now(),
         status = case when status = 'invited' then 'active'::public.user_status else status end
   where id = auth.uid() and status in ('active', 'invited');
end $$;

create or replace function public.update_own_profile(p_full_name text, p_job_title text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require_active();
  if length(trim(coalesce(p_full_name, ''))) = 0 then
    raise exception 'Name is required' using errcode = 'P0001';
  end if;
  update public.user_profiles set full_name = left(trim(p_full_name), 160), job_title = left(nullif(trim(p_job_title), ''), 120)
   where id = auth.uid();
end $$;

-- -----------------------------------------------------------------------------
-- User administration
-- -----------------------------------------------------------------------------
create or replace function app.max_role_rank(p_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(max(r.rank), 0) from public.user_roles ur join public.roles r on r.id = ur.role_id
   where ur.user_id = p_user
$$;

-- Raises unless the caller may grant/manage the given role codes.
create or replace function app.assert_can_grant(p_me public.user_profiles, p_role_codes text[]) returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_role public.roles; v_code text;
begin
  foreach v_code in array p_role_codes loop
    select * into v_role from public.roles
     where code = v_code and (organisation_id is null or organisation_id = p_me.organisation_id)
     order by organisation_id nulls last limit 1;
    if v_role.id is null then
      raise exception 'Unknown role %', v_code using errcode = 'P0001';
    end if;
    if not app.has_permission('users.manage_privileged')
       and (v_role.is_privileged or v_role.rank >= app.max_role_rank(p_me.id)) then
      raise exception 'You are not allowed to grant the % role', v_role.name using errcode = '42501';
    end if;
  end loop;
end $$;

create or replace function app.assert_can_manage_user(p_me public.user_profiles, p_target uuid) returns public.user_profiles
language plpgsql stable security definer set search_path = '' as $$
declare v_target public.user_profiles;
begin
  select * into v_target from public.user_profiles where id = p_target and organisation_id = p_me.organisation_id;
  if v_target.id is null then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if v_target.id = p_me.id then
    raise exception 'You cannot change your own access' using errcode = '42501';
  end if;
  if not app.has_permission('users.manage_privileged') and exists (
      select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
       where ur.user_id = p_target and (r.is_privileged or r.rank >= app.max_role_rank(p_me.id))) then
    raise exception 'Only a Super Admin can manage this user' using errcode = '42501';
  end if;
  return v_target;
end $$;

create or replace function app.assert_super_admin_remains(p_org uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.user_roles ur join public.roles r on r.id = ur.role_id
                   join public.user_profiles up on up.id = ur.user_id
                  where up.organisation_id = p_org and up.status = 'active' and r.code = 'super_admin') then
    raise exception 'At least one active Super Admin must remain' using errcode = 'P0001';
  end if;
end $$;

-- Called by the server after creating the auth invitation (service role) to create
-- the profile and roles. Authorisation is checked here against the inviting user.
create or replace function public.provision_invited_user(p_user_id uuid, p_email text, p_full_name text,
  p_role_codes text[], p_job_title text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_code text;
begin
  v_me := app.require_permission('users.manage');
  if not exists (select 1 from auth.users u where u.id = p_user_id and lower(u.email) = lower(p_email)) then
    raise exception 'Invitation not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.user_profiles where id = p_user_id) then
    raise exception 'This person already has an account' using errcode = 'P0001';
  end if;
  if coalesce(cardinality(p_role_codes), 0) = 0 then
    raise exception 'Choose at least one role' using errcode = 'P0001';
  end if;
  perform app.assert_can_grant(v_me, p_role_codes);
  perform app.audit_context('user.invited');
  insert into public.user_profiles (id, organisation_id, full_name, email, job_title, status, invited_by)
  values (p_user_id, v_me.organisation_id, trim(p_full_name), lower(trim(p_email)), nullif(trim(p_job_title), ''),
          'invited', v_me.id);
  foreach v_code in array p_role_codes loop
    insert into public.user_roles (user_id, organisation_id, role_id, granted_by)
    select p_user_id, v_me.organisation_id, r.id, v_me.id from public.roles r
     where r.code = v_code and (r.organisation_id is null or r.organisation_id = v_me.organisation_id)
     order by r.organisation_id nulls last limit 1;
  end loop;
end $$;

create or replace function public.set_user_roles(p_user_id uuid, p_role_codes text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_target public.user_profiles; v_code text;
begin
  v_me := app.require_permission('users.manage');
  v_target := app.assert_can_manage_user(v_me, p_user_id);
  if coalesce(cardinality(p_role_codes), 0) = 0 then
    raise exception 'Choose at least one role' using errcode = 'P0001';
  end if;
  perform app.assert_can_grant(v_me, p_role_codes);
  perform app.audit_context('user.roles_changed');
  delete from public.user_roles where user_id = v_target.id;
  foreach v_code in array p_role_codes loop
    insert into public.user_roles (user_id, organisation_id, role_id, granted_by)
    select v_target.id, v_me.organisation_id, r.id, v_me.id from public.roles r
     where r.code = v_code and (r.organisation_id is null or r.organisation_id = v_me.organisation_id)
     order by r.organisation_id nulls last limit 1
    on conflict do nothing;
  end loop;
  perform app.assert_super_admin_remains(v_me.organisation_id);
end $$;

-- Suspend, deactivate or reactivate an account. Expense history is always preserved.
create or replace function public.set_user_status(p_user_id uuid, p_status public.user_status) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_target public.user_profiles;
begin
  v_me := app.require_permission('users.manage');
  v_target := app.assert_can_manage_user(v_me, p_user_id);
  if p_status = 'invited' then
    raise exception 'Invalid status' using errcode = 'P0001';
  end if;
  if p_status = 'active' and v_target.status = 'invited' then
    raise exception 'Invited users become active when they accept their invitation' using errcode = 'P0001';
  end if;
  perform app.audit_context('user.status_' || p_status::text);
  update public.user_profiles set status = p_status, status_changed_by = v_me.id,
    suspended_at = case when p_status = 'suspended' then now() else null end,
    deactivated_at = case when p_status = 'deactivated' then now() else null end
   where id = v_target.id;
  perform app.assert_super_admin_remains(v_me.organisation_id);
end $$;

-- Replace a user's region/site/department assignments.
-- p_assignments: [{department_id?, region_id?, site_id?, scope: 'member'|'manager'}]
create or replace function public.set_user_assignments(p_user_id uuid, p_assignments jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_target public.user_profiles; v_a jsonb;
begin
  v_me := app.require_permission('users.manage');
  select * into v_target from public.user_profiles where id = p_user_id and organisation_id = v_me.organisation_id;
  if v_target.id is null then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  perform app.audit_context('user.assignments_changed');
  delete from public.user_assignments where user_id = v_target.id;
  for v_a in select * from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) loop
    if (v_a ->> 'site_id') is not null and not exists (select 1 from public.sites where id = (v_a ->> 'site_id')::uuid and organisation_id = v_me.organisation_id)
       or (v_a ->> 'region_id') is not null and not exists (select 1 from public.regions where id = (v_a ->> 'region_id')::uuid and organisation_id = v_me.organisation_id)
       or (v_a ->> 'department_id') is not null and not exists (select 1 from public.departments where id = (v_a ->> 'department_id')::uuid and organisation_id = v_me.organisation_id) then
      raise exception 'Invalid assignment' using errcode = 'P0001';
    end if;
    insert into public.user_assignments (organisation_id, user_id, department_id, region_id, site_id, scope, created_by)
    values (v_me.organisation_id, v_target.id, nullif(v_a ->> 'department_id', '')::uuid,
            nullif(v_a ->> 'region_id', '')::uuid, nullif(v_a ->> 'site_id', '')::uuid,
            coalesce(nullif(v_a ->> 'scope', ''), 'member')::public.assignment_scope, v_me.id);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Settings administration
-- -----------------------------------------------------------------------------
create or replace function public.upsert_category(p_id uuid, p_name text, p_description text,
  p_sort_order integer, p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_id uuid;
begin
  v_me := app.require_permission('categories.manage');
  if p_id is null then
    insert into public.expense_categories (organisation_id, name, description, sort_order, is_active)
    values (v_me.organisation_id, trim(p_name), nullif(trim(p_description), ''), coalesce(p_sort_order, 100), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.expense_categories set name = trim(p_name), description = nullif(trim(p_description), ''),
           sort_order = coalesce(p_sort_order, sort_order), is_active = coalesce(p_is_active, is_active)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Category not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.reorder_categories(p_ids uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; i integer;
begin
  v_me := app.require_permission('categories.manage');
  for i in 1 .. coalesce(array_length(p_ids, 1), 0) loop
    update public.expense_categories set sort_order = i * 10
     where id = p_ids[i] and organisation_id = v_me.organisation_id;
  end loop;
end $$;

create or replace function public.upsert_classification(p_id uuid, p_code text, p_name text, p_notes text, p_is_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_id uuid;
begin
  v_me := app.require_permission('classifications.manage');
  if p_id is null then
    insert into public.accounting_classifications (organisation_id, code, name, notes, is_active)
    values (v_me.organisation_id, trim(p_code), trim(p_name), nullif(trim(p_notes), ''), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.accounting_classifications set code = trim(p_code), name = trim(p_name),
           notes = nullif(trim(p_notes), ''), is_active = coalesce(p_is_active, is_active)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Classification not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.upsert_approval_rule(p_id uuid, p_name text, p_min_amount_minor bigint,
  p_max_amount_minor bigint, p_approver_role_codes text[], p_required_approvals smallint,
  p_priority integer, p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_id uuid; v_code text;
begin
  v_me := app.require_permission('settings.manage');
  foreach v_code in array p_approver_role_codes loop
    if not exists (select 1 from public.roles r join public.role_permissions rp on rp.role_id = r.id
                    where r.code = v_code and rp.permission_code = 'expenses.approve'
                      and (r.organisation_id is null or r.organisation_id = v_me.organisation_id)) then
      raise exception 'Role % cannot approve expenses', v_code using errcode = 'P0001';
    end if;
  end loop;
  if p_id is null then
    insert into public.approval_rules (organisation_id, name, min_amount_minor, max_amount_minor,
      approver_role_codes, required_approvals, priority, is_active)
    values (v_me.organisation_id, trim(p_name), coalesce(p_min_amount_minor, 0), p_max_amount_minor,
      p_approver_role_codes, coalesce(p_required_approvals, 1), coalesce(p_priority, 100), coalesce(p_is_active, true))
    returning id into v_id;
  else
    update public.approval_rules set name = trim(p_name), min_amount_minor = coalesce(p_min_amount_minor, 0),
      max_amount_minor = p_max_amount_minor, approver_role_codes = p_approver_role_codes,
      required_approvals = coalesce(p_required_approvals, 1), priority = coalesce(p_priority, 100),
      is_active = coalesce(p_is_active, true)
     where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    if v_id is null then raise exception 'Rule not found' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end $$;

-- p_settings keys mirror application_settings columns.
create or replace function public.update_application_settings(p_settings jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_permission('settings.manage');
  if p_settings ? 'mfa_required_for_privileged' and not (p_settings ->> 'mfa_required_for_privileged')::boolean
     and not app.has_permission('users.manage_privileged') then
    raise exception 'Only a Super Admin can change the MFA requirement' using errcode = '42501';
  end if;
  update public.application_settings s set
    expense_reference_prefix = coalesce(p_settings ->> 'expense_reference_prefix', s.expense_reference_prefix),
    max_upload_mb = coalesce((p_settings ->> 'max_upload_mb')::integer, s.max_upload_mb),
    mfa_required_for_privileged = coalesce((p_settings ->> 'mfa_required_for_privileged')::boolean, s.mfa_required_for_privileged),
    require_approval_before_payment = coalesce((p_settings ->> 'require_approval_before_payment')::boolean, s.require_approval_before_payment),
    ai_extraction_enabled = coalesce((p_settings ->> 'ai_extraction_enabled')::boolean, s.ai_extraction_enabled),
    financial_year_start_month = coalesce((p_settings ->> 'financial_year_start_month')::smallint, s.financial_year_start_month),
    financial_year_start_day = coalesce((p_settings ->> 'financial_year_start_day')::smallint, s.financial_year_start_day),
    duplicate_date_window_days = coalesce((p_settings ->> 'duplicate_date_window_days')::smallint, s.duplicate_date_window_days),
    approval_policy_confirmed = coalesce((p_settings ->> 'approval_policy_confirmed')::boolean, s.approval_policy_confirmed),
    updated_by = v_me.id
   where organisation_id = v_me.organisation_id;
end $$;

create or replace function public.upsert_location(p_kind text, p_id uuid, p_name text, p_region_id uuid,
  p_code text, p_is_active boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_id uuid;
begin
  v_me := app.require_permission('settings.manage');
  if p_kind = 'region' then
    if p_id is null then
      insert into public.regions (organisation_id, name) values (v_me.organisation_id, trim(p_name)) returning id into v_id;
    else
      update public.regions set name = trim(p_name), is_active = coalesce(p_is_active, is_active)
       where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    end if;
  elsif p_kind = 'site' then
    if p_id is null then
      insert into public.sites (organisation_id, name, region_id, code)
      values (v_me.organisation_id, trim(p_name), p_region_id, nullif(trim(p_code), '')) returning id into v_id;
    else
      update public.sites set name = trim(p_name), region_id = p_region_id, code = nullif(trim(p_code), ''),
             is_active = coalesce(p_is_active, is_active)
       where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    end if;
  elsif p_kind = 'department' then
    if p_id is null then
      insert into public.departments (organisation_id, name) values (v_me.organisation_id, trim(p_name)) returning id into v_id;
    else
      update public.departments set name = trim(p_name), is_active = coalesce(p_is_active, is_active)
       where id = p_id and organisation_id = v_me.organisation_id returning id into v_id;
    end if;
  else
    raise exception 'Unknown location type' using errcode = 'P0001';
  end if;
  if v_id is null then raise exception 'Not found' using errcode = 'P0002'; end if;
  return v_id;
end $$;

create or replace function public.update_retention_policy(p_record_type text, p_retain_years smallint, p_notes text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles;
begin
  v_me := app.require_permission('retention.manage');
  insert into public.retention_policies (organisation_id, record_type, retain_years, notes)
  values (v_me.organisation_id, p_record_type, p_retain_years, nullif(trim(p_notes), ''))
  on conflict (organisation_id, record_type) do update
    set retain_years = excluded.retain_years, notes = excluded.notes, updated_at = now();
end $$;
