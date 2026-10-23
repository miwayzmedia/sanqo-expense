-- =============================================================================
-- NTS Flow — 0006 Security hardening (from internal security review)
-- Language: PostgreSQL (plpgsql)
--
-- 1. Documents can only be registered by the server (service role) after it has
--    validated the stored bytes; the object must exist with the declared size.
--    Users can no longer upload directly into storage (signed URLs are issued by
--    the server) nor register/forge document metadata or AI results themselves.
-- 2. Amount corrections on any open/approved expense start a new approval round
--    under the correct rule; net + VAT consistency and location ownership checked.
-- 3. Assignment changes follow the same user-management hierarchy as roles/status.
-- (Sites already reference regions through a composite (id, organisation_id) key.)
-- 5. Audit entries written by server-side calls record the acting user.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Audit actor for service-role calls made on behalf of a user
-- ---------------------------------------------------------------------------
create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid; v_id text; v_before jsonb; v_after jsonb;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_before := to_jsonb(old); end if;
  if tg_op in ('INSERT', 'UPDATE') then v_after := to_jsonb(new); end if;
  if tg_op = 'UPDATE' and (v_before - 'updated_at') = (v_after - 'updated_at') then
    return new;
  end if;
  v_org := coalesce((v_after ->> 'organisation_id'), (v_before ->> 'organisation_id'))::uuid;
  v_id := coalesce(v_after ->> 'id', v_before ->> 'id', v_after ->> 'user_id', v_before ->> 'user_id');
  insert into public.audit_logs (organisation_id, actor_id, event, entity_type, entity_id, reason, before_data, after_data)
  values (
    v_org,
    coalesce(auth.uid(), nullif(current_setting('nts.actor', true), '')::uuid),
    coalesce(nullif(current_setting('nts.audit_event', true), ''), tg_table_name || '.' || lower(tg_op)),
    tg_table_name, v_id, nullif(current_setting('nts.audit_reason', true), ''), v_before, v_after
  );
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------------------
-- 1. Document registration
-- ---------------------------------------------------------------------------

-- Pre-flight check run with the user's own session before the server issues a
-- signed upload URL or validates an upload.
create or replace function public.assert_can_attach_document(p_expense_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses;
begin
  v_me := app.require_permission('expenses.create_own');
  v_exp := app.lock_expense(p_expense_id);
  if v_exp.employee_id <> v_me.id then
    raise exception 'You can only attach documents to your own expenses' using errcode = '42501';
  end if;
  if v_exp.status not in ('draft', 'changes_requested') then
    raise exception 'Documents can only be added while the expense is being edited' using errcode = 'P0001';
  end if;
  if (select count(*) from public.documents where expense_id = v_exp.id) >= 10 then
    raise exception 'A maximum of 10 documents can be attached to one expense' using errcode = 'P0001';
  end if;
end $$;

drop function if exists public.register_document(uuid, text, text, text, bigint, text, integer, public.document_kind);

-- Server-only registration (service role) on behalf of p_actor, after the server
-- has validated the file contents and computed its hash.
create or replace function public.register_document(p_actor uuid, p_expense_id uuid, p_storage_path text, p_filename text,
  p_mime text, p_size bigint, p_sha256 text, p_page_count integer, p_kind public.document_kind)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_exp public.expenses; v_id uuid; v_max integer; v_obj_size bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Documents are registered by the server after validation' using errcode = '42501';
  end if;
  select * into v_me from public.user_profiles where id = p_actor;
  if v_me.id is null or v_me.status <> 'active' then
    raise exception 'Your account is not active' using errcode = '42501';
  end if;
  select * into v_exp from public.expenses where id = p_expense_id and organisation_id = v_me.organisation_id for update;
  if v_exp.id is null or v_exp.employee_id <> v_me.id then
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
  -- The stored object must exist and match the validated size.
  select coalesce((metadata ->> 'size')::bigint, (metadata ->> 'contentLength')::bigint) into v_obj_size
    from storage.objects where bucket_id = 'documents' and name = p_storage_path;
  if not found then
    raise exception 'The uploaded file was not found' using errcode = 'P0001';
  end if;
  if v_obj_size is not null and v_obj_size <> p_size then
    raise exception 'The uploaded file does not match its validation record' using errcode = 'P0001';
  end if;

  perform set_config('nts.actor', p_actor::text, true);
  perform app.audit_context('document.uploaded');
  insert into public.documents (organisation_id, expense_id, uploaded_by, storage_path, original_filename,
                                mime_type, size_bytes, sha256, page_count, kind)
  values (v_exp.organisation_id, v_exp.id, v_me.id, p_storage_path, left(p_filename, 255),
          p_mime, p_size, lower(p_sha256), p_page_count, coalesce(p_kind, 'receipt'))
  returning id into v_id;
  update public.expenses set employee_confirmed_at = null where id = v_exp.id;
  return v_id;
end $$;

drop function if exists public.record_extraction(uuid, public.extraction_status, text, text, jsonb, text);

-- Server-only: store the validated result of a server-side AI run for p_actor's document.
create or replace function public.record_extraction(p_actor uuid, p_document_id uuid, p_status public.extraction_status,
  p_provider text, p_model text, p_result jsonb, p_error text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_doc public.documents; v_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Extraction results are recorded by the server' using errcode = '42501';
  end if;
  select d.* into v_doc from public.documents d
    join public.expenses e on e.id = d.expense_id
    join public.user_profiles up on up.id = p_actor and up.status = 'active' and up.organisation_id = d.organisation_id
   where d.id = p_document_id and e.employee_id = p_actor;
  if v_doc.id is null then
    raise exception 'Document not found' using errcode = 'P0002';
  end if;
  perform set_config('nts.actor', p_actor::text, true);
  insert into public.document_extractions (organisation_id, document_id, expense_id, status, provider, model,
                                           result, error_message, requested_by, completed_at)
  values (v_doc.organisation_id, v_doc.id, v_doc.expense_id, p_status, left(p_provider, 60), left(p_model, 120),
          p_result, left(p_error, 1000), p_actor, case when p_status = 'pending' then null else now() end)
  returning id into v_id;
  return v_id;
end $$;

-- Users may no longer write to storage directly: uploads use server-issued signed URLs.
drop policy if exists nts_documents_insert on storage.objects;

-- ---------------------------------------------------------------------------
-- 2. Controlled corrections
-- ---------------------------------------------------------------------------
create or replace function public.correct_expense(p_expense_id uuid, p_changes jsonb, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_me public.user_profiles; v_exp public.expenses; v_after public.expenses; v_rule public.approval_rules;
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
  -- Referenced records must belong to the same organisation
  if (p_changes ? 'category_id' and not exists (select 1 from public.expense_categories where id = nullif(p_changes ->> 'category_id', '')::uuid and organisation_id = v_exp.organisation_id and is_active))
     or (nullif(p_changes ->> 'site_id', '') is not null and not exists (select 1 from public.sites where id = (p_changes ->> 'site_id')::uuid and organisation_id = v_exp.organisation_id))
     or (nullif(p_changes ->> 'region_id', '') is not null and not exists (select 1 from public.regions where id = (p_changes ->> 'region_id')::uuid and organisation_id = v_exp.organisation_id))
     or (nullif(p_changes ->> 'department_id', '') is not null and not exists (select 1 from public.departments where id = (p_changes ->> 'department_id')::uuid and organisation_id = v_exp.organisation_id)) then
    raise exception 'Invalid category or location' using errcode = 'P0001';
  end if;
  v_new_amount := coalesce(nullif(p_changes ->> 'amount_minor', '')::bigint, v_exp.amount_minor);
  if v_new_amount is null or v_new_amount <= 0 then
    raise exception 'The amount must be greater than zero' using errcode = 'P0001';
  end if;
  if v_new_amount <> v_exp.amount_minor and v_exp.amount_paid_minor > 0 then
    raise exception 'Reverse recorded payments before correcting the amount' using errcode = 'P0001';
  end if;
  if p_changes ? 'paid_by' and v_exp.amount_paid_minor > 0 then
    raise exception 'Reverse recorded payments before changing who paid' using errcode = 'P0001';
  end if;
  v_supplier := case when p_changes ? 'supplier_name'
    then app.upsert_supplier(v_exp.organisation_id, p_changes ->> 'supplier_name', null, null, v_me.id)
    else v_exp.supplier_id end;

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
   where id = v_exp.id
   returning * into v_after;

  if v_after.net_minor is not null and v_after.vat_minor is not null and v_after.net_minor + v_after.vat_minor <> v_after.amount_minor then
    raise exception 'Net amount plus VAT must equal the total amount' using errcode = 'P0001';
  end if;

  -- Any amount change restarts approval under the rule for the new amount;
  -- approvals given for the old amount no longer count.
  if v_new_amount <> v_exp.amount_minor then
    select * into v_rule from public.approval_rules r
     where r.organisation_id = v_exp.organisation_id and r.is_active
       and v_new_amount >= r.min_amount_minor and (r.max_amount_minor is null or v_new_amount < r.max_amount_minor)
     order by r.priority, r.min_amount_minor desc limit 1;
    if v_rule.id is null then
      raise exception 'No approval rule covers the corrected amount' using errcode = 'P0001';
    end if;
    update public.approval_requests set is_open = false, closed_at = now() where expense_id = v_exp.id and is_open;
    update public.expenses set status = 'under_review', decided_at = null, approved_at = null where id = v_exp.id;
    select coalesce(max(round), 0) + 1 into v_round from public.approval_requests where expense_id = v_exp.id;
    insert into public.approval_requests (organisation_id, expense_id, round, rule_id, required_approvals, approver_role_codes)
    values (v_exp.organisation_id, v_exp.id, v_round, v_rule.id, v_rule.required_approvals, v_rule.approver_role_codes);
  end if;
  perform set_config('nts.correction', '', true);
  perform app.notify(v_exp.organisation_id, v_exp.employee_id, 'expense.corrected',
    'Expense ' || v_exp.reference || ' was corrected', trim(p_reason), v_exp.id);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Assignments follow the user-management hierarchy
-- ---------------------------------------------------------------------------
create or replace function public.set_user_assignments(p_user_id uuid, p_assignments jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_me public.user_profiles; v_target public.user_profiles; v_a jsonb;
begin
  v_me := app.require_permission('users.manage');
  v_target := app.assert_can_manage_user(v_me, p_user_id);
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

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.register_document(uuid, uuid, text, text, text, bigint, text, integer, public.document_kind) from public, anon, authenticated;
revoke execute on function public.record_extraction(uuid, uuid, public.extraction_status, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.register_document(uuid, uuid, text, text, text, bigint, text, integer, public.document_kind) to service_role;
grant execute on function public.record_extraction(uuid, uuid, public.extraction_status, text, text, jsonb, text) to service_role;
revoke execute on function public.assert_can_attach_document(uuid) from public, anon;
grant execute on function public.assert_can_attach_document(uuid) to authenticated;
grant execute on function public.correct_expense(uuid, jsonb, text), public.set_user_assignments(uuid, jsonb) to authenticated;
