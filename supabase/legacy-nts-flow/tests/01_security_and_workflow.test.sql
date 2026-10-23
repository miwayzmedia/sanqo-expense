-- =============================================================================
-- NTS Flow database tests — security (RLS, permissions, MFA) and core workflow.
-- Language: PostgreSQL. Run via scripts/test-db.sh. Any failed assertion aborts.
-- =============================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create schema if not exists tests;
grant usage on schema tests to authenticated;

-- Impersonate a user for subsequent statements (claims as PostgREST would set them).
create or replace function tests.login(p_user uuid, p_aal text default 'aal2') returns void
language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, false);
$$;

-- Assert that a statement fails with an error message matching a pattern.
create or replace function tests.throws(p_sql text, p_pattern text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm !~* p_pattern then
      raise exception 'Expected error matching "%", got "%" for: %', p_pattern, sqlerrm, p_sql;
    end if;
    return;
  end;
  raise exception 'Expected an error matching "%" but statement succeeded: %', p_pattern, p_sql;
end $$;

create or replace function tests.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'ASSERTION FAILED [%]: expected %, got %', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok - %', p_label;
end $$;
-- Register a document the way the server does (service role, on behalf of p_actor).
create or replace function tests.register_doc(p_actor uuid, p_expense uuid, p_path text, p_name text, p_mime text,
  p_size bigint, p_sha text, p_pages integer, p_kind public.document_kind) returns uuid
language plpgsql security definer as $$
declare v_claims text := current_setting('request.jwt.claims', true); v uuid;
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  begin
    v := public.register_document(p_actor, p_expense, p_path, p_name, p_mime, p_size, p_sha, p_pages, p_kind);
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), false);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), false);
  return v;
end $$;
-- Simulate the server storing an uploaded object (users cannot write to storage directly)
create or replace function tests.put_object(p_path text) returns void language sql security definer as $$
  insert into storage.objects (bucket_id, name) values ('documents', p_path);
$$;

grant execute on all functions in schema tests to authenticated;

-- Shared state across the script (fixed ids keep the script readable)
create table tests.ids (k text primary key, v uuid);
grant select, insert on tests.ids to authenticated;
create or replace function tests.id(p_k text) returns uuid language sql stable as $$ select v from tests.ids where k = p_k $$;

-- -----------------------------------------------------------------------------
-- Fixtures (as superuser)
-- -----------------------------------------------------------------------------
do $$
declare
  a uuid := app.provision_organisation('NTS Group', 'nts');
  b uuid := app.provision_organisation('Other Ltd', 'other');
  r1 uuid; s1 uuid; s2 uuid;
  u record;
begin
  insert into tests.ids values ('orgA', a), ('orgB', b);
  insert into public.regions (organisation_id, name) values (a, 'North') returning id into r1;
  insert into public.sites (organisation_id, region_id, name) values (a, r1, 'Leeds Depot') returning id into s1;
  insert into public.sites (organisation_id, region_id, name) values (a, null, 'London Office') returning id into s2;
  insert into tests.ids values ('r1', r1), ('s1', s1), ('s2', s2);

  for u in select * from (values
      ('admin', 'admin@nts.test', 'Ada Admin', 'super_admin', a),
      ('ho',    'ho@nts.test',    'Harry HeadOffice', 'head_office_admin', a),
      ('fin',   'fin@nts.test',   'Fiona HeadOffice2', 'head_office_admin', a),
      ('am',    'am@nts.test',    'Amir AreaManager', 'area_manager', a),
      ('emp1',  'emp1@nts.test',  'Emma Employee', 'employee', a),
      ('emp2',  'emp2@nts.test',  'Ed Employee', 'employee', a),
      ('empB',  'empb@other.test','Bob Other', 'employee', b),
      ('finB',  'finb@other.test','Bea OtherHeadOffice', 'head_office_admin', b)) t(k, email, name, role, org) loop
    insert into auth.users (email) values (u.email) returning id into r1;
    insert into tests.ids values (u.k, r1);
    insert into public.user_profiles (id, organisation_id, full_name, email, status)
    values (r1, u.org, u.name, u.email, 'active');
    insert into public.user_roles (user_id, organisation_id, role_id)
    select r1, u.org, id from public.roles where code = u.role and organisation_id is null;
  end loop;

  insert into public.user_assignments (organisation_id, user_id, site_id, scope)
  values (a, tests.id('emp1'), s1, 'member');
  insert into public.user_assignments (organisation_id, user_id, region_id, scope)
  values (a, tests.id('am'), tests.id('r1'), 'manager');
end $$;

-- Category ids
insert into tests.ids select 'cat_fuel', id from public.expense_categories
 where organisation_id = tests.id('orgA') and name = 'Fuel & Vehicle';
insert into tests.ids select 'cat_other', id from public.expense_categories
 where organisation_id = tests.id('orgA') and is_other;

select tests.eq((select count(*)::int from public.expense_categories where organisation_id = tests.id('orgA')), 9,
  'nine default categories provisioned including Other');

-- -----------------------------------------------------------------------------
-- Employee drafts, compulsory documents, submission
-- -----------------------------------------------------------------------------
select tests.login(tests.id('emp1'), 'aal1');
set role authenticated;

insert into tests.ids select 'e1', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Diesel for the van — Leeds job (my own words)',
  'category_id', tests.id('cat_fuel'), 'supplier_name', 'Shell Leeds', 'purchase_date', '2026-10-10',
  'amount_minor', 2500, 'net_minor', 2083, 'vat_minor', 417, 'vat_rate', 20,
  'paid_by', 'employee', 'payment_method', 'personal_card', 'site_id', tests.id('s1')));

select tests.eq((select reference from public.expenses where id = tests.id('e1')), 'NTS-EXP-000001',
  'first expense gets reference NTS-EXP-000001');
select tests.eq((select region_id from public.expenses where id = tests.id('e1')), tests.id('r1'),
  'site implies region');

select tests.throws(format('select public.submit_expense(%L, true)', tests.id('e1')),
  'receipt or invoice must be attached');
select tests.throws(format('update public.expenses set status = ''submitted'' where id = %L', tests.id('e1')),
  'permission denied');
select tests.throws(format($q$insert into public.documents (organisation_id, expense_id, uploaded_by, storage_path,
  original_filename, mime_type, size_bytes, sha256) values (%L, %L, %L, %L, 'x.pdf', 'application/pdf', 10, repeat('a', 64))$q$,
  tests.id('orgA'), tests.id('e1'), tests.id('emp1'), tests.id('orgA') || '/' || tests.id('e1') || '/x.pdf'),
  'permission denied');
select tests.throws('delete from public.audit_logs', 'permission denied');

-- Users cannot write to storage directly (uploads use server-issued signed URLs)
select tests.throws(format('insert into storage.objects (bucket_id, name) values (''documents'', %L)',
  tests.id('orgA') || '/' || tests.id('e1') || '/direct.jpg'), 'row-level security');
-- Users cannot register (forge) documents or AI results themselves
select tests.throws(format($q$select public.register_document(%L, %L, 'x', 'x.jpg', 'image/jpeg', 1, repeat('a', 64), null, 'receipt')$q$,
  tests.id('emp1'), tests.id('e1')), 'permission denied');
select tests.throws(format($q$select public.record_extraction(%L, gen_random_uuid(), 'succeeded', 'x', 'x', '{}', null)$q$, tests.id('emp1')),
  'permission denied');
select public.assert_can_attach_document(tests.id('e1'));
-- The server can only register an object that really exists
select tests.throws(format($q$select tests.register_doc(%L, %L, %L, 'r.jpg', 'image/jpeg', 10, repeat('ab', 32), null, 'receipt')$q$,
  tests.id('emp1'), tests.id('e1'), tests.id('orgA') || '/' || tests.id('e1') || '/missing.jpg'), 'not found');
select tests.put_object(tests.id('orgA') || '/' || tests.id('e1') || '/receipt1.jpg');
select tests.register_doc(tests.id('emp1'), tests.id('e1'), tests.id('orgA') || '/' || tests.id('e1') || '/receipt1.jpg',
  'receipt.jpg', 'image/jpeg', 123456, repeat('ab', 32), null, 'receipt');

select tests.throws(format('select public.submit_expense(%L, false)', tests.id('e1')), 'confirm');
select public.submit_expense(tests.id('e1'), true);
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'submitted', 'expense submitted');
select tests.throws(format('select public.save_expense_draft(%L, ''{"description":"changed"}'')', tests.id('e1')),
  'can no longer be edited');
select tests.throws(format('select public.assert_can_attach_document(%L)', tests.id('e1')), 'only be added while');
select tests.throws(format('insert into storage.objects (bucket_id, name) values (''documents'', %L)',
  tests.id('orgA') || '/' || tests.id('e1') || '/late.jpg'), 'row-level security');
-- Employees cannot decide anything
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e1')), 'permission denied');
reset role;

select tests.eq((select count(*)::int from public.notifications where expense_id = tests.id('e1') and type = 'expense.submitted'),
  3, 'three approvers notified (super admin and two head office users)');

-- Superuser cannot bypass the compulsory document rule either
do $$
declare v uuid;
begin
  insert into public.expenses (organisation_id, employee_id, created_by, description, amount_minor)
  values (tests.id('orgA'), tests.id('emp2'), tests.id('emp2'), 'no doc', 100) returning id into v;
  insert into tests.ids values ('e_nodoc', v);
end $$;
select tests.throws(format('update public.expenses set status = ''submitted'' where id = %L', tests.id('e_nodoc')),
  'receipt or invoice must be attached');
select tests.throws(format($q$insert into public.expenses (organisation_id, employee_id, created_by, status)
  values (%L, %L, %L, 'approved')$q$, tests.id('orgA'), tests.id('emp2'), tests.id('emp2')), 'created as drafts');
select tests.throws(format('update public.expenses set description = ''rewritten'' where id = %L', tests.id('e1')),
  'original expense description cannot be changed');
select tests.throws(format('update public.expenses set reference = ''X'' where id = %L', tests.id('e1')), 'permanent');
select tests.throws(format('delete from public.expenses where id = %L', tests.id('e1')), 'cannot be deleted');
select tests.throws(format('update public.expense_categories set is_active = false where id = %L', tests.id('cat_other')),
  'must remain available');

-- -----------------------------------------------------------------------------
-- Visibility: ownership, area manager scope, cross-organisation isolation
-- -----------------------------------------------------------------------------
set role authenticated;
select tests.login(tests.id('emp2'), 'aal1');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('e1')), 0, 'other employee cannot see expense');
select tests.eq((select count(*)::int from public.documents where expense_id = tests.id('e1')), 0, 'other employee cannot see documents');
select tests.eq((select count(*)::int from storage.objects where name like '%' || tests.id('e1') || '%'), 0, 'other employee cannot read stored files');
select tests.eq((select count(*)::int from public.expense_register where id = tests.id('e1')), 0, 'register view honours RLS');
select tests.throws(format('insert into storage.objects (bucket_id, name) values (''documents'', %L)',
  tests.id('orgA') || '/' || tests.id('e1') || '/evil.jpg'), 'row-level security');

select tests.login(tests.id('am'), 'aal1');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('e1')), 1, 'area manager sees expense in managed region');
select tests.eq((select count(*)::int from storage.objects where name like '%' || tests.id('e1') || '%'), 1, 'area manager can read document in managed region');
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e1')), 'permission denied');

select tests.login(tests.id('empB'), 'aal1');
select tests.eq((select count(*)::int from public.expenses), 0, 'other organisation employee sees nothing');
select tests.login(tests.id('finB'), 'aal2');
select tests.eq((select count(*)::int from public.expenses), 0, 'other organisation finance (view_all) sees nothing');
select tests.eq((select count(*)::int from public.user_profiles where organisation_id = tests.id('orgA')), 0, 'no cross-org profiles');
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e1')), 'not found');

-- -----------------------------------------------------------------------------
-- MFA for privileged roles, self-approval prevention, approvals
-- -----------------------------------------------------------------------------
select tests.login(tests.id('fin'), 'aal1');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('e1')), 0, 'finance without MFA (aal1) cannot see all expenses');
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e1')), 'multi-factor');

select tests.login(tests.id('fin'), 'aal2');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('e1')), 1, 'finance with MFA sees all expenses');

-- Finance's own expense
insert into tests.ids select 'e_fin', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Train to Manchester', 'category_id', tests.id('cat_other'), 'purchase_date', '2026-10-11',
  'amount_minor', 4000, 'paid_by', 'employee', 'supplier_name', 'Northern Rail'));
reset role;
insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || tests.id('e_fin') || '/t.pdf');
set role authenticated;
select tests.register_doc(auth.uid(), tests.id('e_fin'), tests.id('orgA') || '/' || tests.id('e_fin') || '/t.pdf',
  'ticket.pdf', 'application/pdf', 5000, repeat('ef', 32), 1, 'receipt');
select public.submit_expense(tests.id('e_fin'), true);
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e_fin')), 'own expense');
select tests.throws(format('select public.start_review(%L)', tests.id('e_fin')), 'own expense');
reset role;
select tests.throws(format($q$insert into public.approval_decisions (organisation_id, approval_request_id, expense_id, decided_by, decision)
  select organisation_id, id, expense_id, %L, 'approved' from public.approval_requests where expense_id = %L$q$,
  tests.id('fin'), tests.id('e_fin')), 'own expense');

set role authenticated;
select tests.login(tests.id('ho'), 'aal2');
select tests.throws(format('select public.decide_expense(%L, ''rejected'', '''')', tests.id('e1')), 'reason');
select public.start_review(tests.id('e1'));
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'under_review', 'moved to under review');
select (public.decide_expense(tests.id('e1'), 'approved', 'Looks fine')) ->> 'status';
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'approved', 'approved by head office');
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e1')), 'not awaiting');
reset role;
select tests.eq((select count(*)::int from public.notifications where user_id = tests.id('emp1') and type = 'expense.approved'),
  1, 'employee notified of approval');

-- -----------------------------------------------------------------------------
-- Duplicate detection
-- -----------------------------------------------------------------------------
set role authenticated;
select tests.login(tests.id('emp2'), 'aal1');
insert into tests.ids select 'e2', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Fuel', 'category_id', tests.id('cat_fuel'), 'supplier_name', '  shell   LEEDS ', 'purchase_date', '2026-10-10',
  'amount_minor', 2500, 'paid_by', 'employee'));
reset role;
insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || tests.id('e2') || '/same.jpg');
set role authenticated;
select tests.register_doc(auth.uid(), tests.id('e2'), tests.id('orgA') || '/' || tests.id('e2') || '/same.jpg',
  'same.jpg', 'image/jpeg', 123456, repeat('ab', 32), null, 'receipt');
select tests.eq((select count(*)::int from public.check_expense_duplicates(tests.id('e2'))), 2,
  'pre-submit warning finds identical hash and same supplier/date/amount');
select tests.eq((select count(*)::int from public.check_expense_duplicates(tests.id('e2')) where matched_reference is not null), 0,
  'employee is not shown another employee''s reference');
select (public.submit_expense(tests.id('e2'), true)) ->> 'possible_duplicates';
select tests.eq((select has_open_duplicate_flag from public.expenses where id = tests.id('e2')), true, 'expense flagged as possible duplicate');
select tests.eq((select count(*)::int from public.expenses where id = tests.id('e1')), 0, 'flag does not expose matched expense');
select tests.login(tests.id('ho'), 'aal2');
select tests.eq((select count(*)::int from public.duplicate_flags where expense_id = tests.id('e2')), 2, 'reviewer sees duplicate flags');
select public.review_duplicate((select id from public.duplicate_flags where expense_id = tests.id('e2') and reason = 'same_document_hash'),
  'confirmed_duplicate', 'Same receipt submitted twice');
select tests.eq((select has_open_duplicate_flag from public.expenses where id = tests.id('e2')), true, 'one flag still open');
select public.review_duplicate((select id from public.duplicate_flags where expense_id = tests.id('e2') and status = 'open'),
  'confirmed_duplicate', 'Same receipt');
select tests.eq((select has_open_duplicate_flag from public.expenses where id = tests.id('e2')), false, 'flags reviewed');
select public.decide_expense(tests.id('e2'), 'rejected', 'Duplicate of an existing claim');
select tests.eq((select status::text from public.expenses where id = tests.id('e2')), 'rejected', 'duplicate rejected — not deleted');

-- -----------------------------------------------------------------------------
-- Payments: partial, overpayment, reversal, no double counting
-- -----------------------------------------------------------------------------
select tests.login(tests.id('ho'), 'aal1');
select tests.throws(format('select public.record_payment(%L, 100, current_date, ''bank_transfer'', null, null)', tests.id('e1')),
  'multi-factor');
select tests.login(tests.id('fin'), 'aal2');
select tests.throws(format('select public.record_payment(%L, 100, current_date, ''bank_transfer'', null, null)', tests.id('e_fin')),
  'Only approved');
insert into tests.ids select 'p1', public.record_payment(tests.id('e1'), 1000, current_date, 'bank_transfer', 'BACS-1', null);
select tests.eq((select payment_status::text from public.expenses where id = tests.id('e1')), 'partially_paid', 'partial payment');
select tests.throws(format('select public.record_payment(%L, 2000, current_date, ''bank_transfer'', null, null)', tests.id('e1')),
  'exceeds the outstanding');
select public.record_payment(tests.id('e1'), 1500, current_date, 'bank_transfer', 'BACS-2', null);
select tests.eq((select payment_status::text from public.expenses where id = tests.id('e1')), 'paid', 'fully paid');
select tests.eq((select amount_paid_minor from public.expenses where id = tests.id('e1')), 2500::bigint, 'paid amount equals total');
select public.reverse_payment(tests.id('p1'), 'Paid to wrong account');
select tests.eq((select amount_paid_minor from public.expenses where id = tests.id('e1')), 1500::bigint, 'reversal reduces paid amount');
select tests.eq((select payment_status::text from public.expenses where id = tests.id('e1')), 'partially_paid', 'status back to partial');
select tests.throws(format('select public.reverse_payment(%L, ''again please'')', tests.id('p1')), 'already been reversed');
select public.record_payment(tests.id('e1'), 1000, current_date, 'bank_transfer', 'BACS-3', null);
select public.mark_reconciled(tests.id('e1'));
select tests.eq((select payment_status::text from public.expenses where id = tests.id('e1')), 'reconciled', 'reconciled');
select tests.eq((select sum(amount_minor) from public.payments where expense_id = tests.id('e1')), 2500::numeric,
  'ledger nets to the expense total');
reset role;
select tests.throws('update public.payments set amount_minor = 1', 'append-only');
select tests.throws('delete from public.payments', 'append-only');
select tests.throws('update public.audit_logs set event = ''x''', 'append-only');
select tests.throws('delete from public.documents', 'append-only');

-- -----------------------------------------------------------------------------
-- Audit trail
-- -----------------------------------------------------------------------------
select tests.eq((select count(*)::int from public.audit_logs where entity_id = tests.id('e1')::text and event = 'expense.submitted'),
  1, 'submission audited');
select tests.eq((select count(*)::int from public.audit_logs where entity_type = 'payments' and event = 'payment.reversed'),
  1, 'payment reversal audited');
select tests.eq((select actor_id from public.audit_logs where event = 'expense.approved' and entity_type = 'expenses' limit 1),
  tests.id('ho'), 'approval actor recorded');
set role authenticated;
select tests.login(tests.id('emp1'), 'aal1');
select tests.eq((select count(*)::int from public.audit_logs), 0, 'employees cannot read audit logs');
select tests.login(tests.id('ho'), 'aal2');
select tests.eq((select count(*)::int > 0 from public.audit_logs), true, 'head office can read audit logs');

-- -----------------------------------------------------------------------------
-- User administration: privilege boundaries, suspension, deactivation
-- -----------------------------------------------------------------------------
select tests.throws(format('select public.set_user_roles(%L, ''{super_admin}'')', tests.id('emp2')), 'not allowed to grant');
select tests.throws(format('select public.set_user_roles(%L, ''{head_office_admin}'')', tests.id('emp2')), 'not allowed to grant');
select tests.throws(format('select public.set_user_status(%L, ''suspended'')', tests.id('fin')), 'Only a Super Admin');
select tests.throws(format('select public.set_user_status(%L, ''suspended'')', tests.id('ho')), 'own access');
select public.set_user_roles(tests.id('emp2'), '{area_manager}');
select public.set_user_status(tests.id('emp2'), 'suspended');
select tests.login(tests.id('emp2'), 'aal1');
select tests.eq((select count(*)::int from public.expenses), 0, 'suspended user sees no expenses');
select tests.throws('select public.save_expense_draft(null, ''{}'')', 'not active');
select tests.login(tests.id('ho'), 'aal2');
select public.set_user_status(tests.id('emp2'), 'deactivated');
select tests.eq((select count(*)::int from public.expenses where employee_id = tests.id('emp2') and submitted_at is not null), 1,
  'deactivated employee history remains visible to head office');
select tests.login(tests.id('admin'), 'aal2');
select public.set_user_roles(tests.id('fin'), '{head_office_admin,area_manager}');
select tests.throws(format('select public.set_user_status(%L, ''suspended'')', tests.id('admin')), 'own access');
reset role;

-- -----------------------------------------------------------------------------
-- Changes requested -> resubmission (round 2); multi-approver thresholds
-- -----------------------------------------------------------------------------
set role authenticated;
select tests.login(tests.id('admin'), 'aal2');
select public.upsert_approval_rule(null, 'Over £1,000 — two approvers', 100000, null,
  '{head_office_admin,super_admin}', 2::smallint, 10, true);
select public.upsert_approval_rule((select id from public.approval_rules where organisation_id = tests.id('orgA') and name like 'Default%'),
  'Under £1,000', 0, 100000, '{head_office_admin,super_admin}', 1::smallint, 100, true);

select tests.login(tests.id('emp1'), 'aal1');
insert into tests.ids select 'e3', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Generator hire for site', 'category_id', tests.id('cat_other'), 'purchase_date', '2026-10-12',
  'amount_minor', 150000, 'paid_by', 'company', 'supplier_name', 'HSS Hire', 'is_invoice', true,
  'invoice_number', 'INV-77', 'invoice_issue_date', '2026-10-12', 'invoice_due_date', '2026-11-12',
  'line_items', jsonb_build_array(jsonb_build_object('description', 'Generator', 'gross_minor', 120000),
                                  jsonb_build_object('description', 'Delivery', 'gross_minor', 30000))));
reset role;
insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || tests.id('e3') || '/inv.pdf');
set role authenticated;
select tests.register_doc(auth.uid(), tests.id('e3'), tests.id('orgA') || '/' || tests.id('e3') || '/inv.pdf',
  'invoice.pdf', 'application/pdf', 9000, repeat('12', 32), 2, 'invoice');
select public.submit_expense(tests.id('e3'), true);
select tests.eq((select required_approvals::int from public.approval_requests where expense_id = tests.id('e3') and is_open), 2,
  'threshold rule requires two approvals');
select tests.login(tests.id('ho'), 'aal2');
select public.decide_expense(tests.id('e3'), 'changes_requested', 'Please attach the delivery note');
select tests.login(tests.id('emp1'), 'aal1');
select tests.eq((select status::text from public.expenses where id = tests.id('e3')), 'changes_requested', 'changes requested');
select public.save_expense_draft(tests.id('e3'), jsonb_build_object(
  'description', 'Generator hire for site (delivery note attached)', 'category_id', tests.id('cat_other'),
  'purchase_date', '2026-10-12', 'amount_minor', 150000, 'paid_by', 'company', 'supplier_name', 'HSS Hire',
  'is_invoice', true, 'invoice_number', 'INV-77', 'invoice_issue_date', '2026-10-12', 'invoice_due_date', '2026-11-12'));
select public.submit_expense(tests.id('e3'), true);
select tests.eq((select max(round)::int from public.approval_requests where expense_id = tests.id('e3')), 2, 'second approval round');
select tests.eq((select count(*)::int from public.expense_line_items where expense_id = tests.id('e3')), 2, 'line items kept as breakdown');
select tests.login(tests.id('ho'), 'aal2');
select public.decide_expense(tests.id('e3'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('e3')), 'under_review', 'one of two approvals');
select tests.throws(format('select public.decide_expense(%L, ''approved'', null)', tests.id('e3')), 'already approved');
select tests.login(tests.id('admin'), 'aal2');
select public.decide_expense(tests.id('e3'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('e3')), 'approved', 'two approvals -> approved');

-- Controlled correction of an approved amount returns it for re-approval; description untouched
select tests.login(tests.id('fin'), 'aal2');
select public.correct_expense(tests.id('e3'), '{"amount_minor": 140000, "vat_minor": null}', 'Credit note received from supplier');
select tests.eq((select status::text from public.expenses where id = tests.id('e3')), 'under_review', 'corrected amount needs re-approval');
select tests.eq((select description from public.expenses where id = tests.id('e3')),
  'Generator hire for site (delivery note attached)', 'original description preserved after correction');
select tests.throws(format('select public.correct_expense(%L, ''{"description":"x"}'', ''trying to rewrite'')', tests.id('e3')),
  'cannot be corrected');

-- -----------------------------------------------------------------------------
-- Dashboard and reporting respect permissions and do not double count
-- -----------------------------------------------------------------------------
select tests.login(tests.id('ho'), 'aal2');
select tests.eq(((public.dashboard_summary('{}'::jsonb)) -> 'paid' ->> 'amount_minor')::bigint, 2500::bigint,
  'paid total equals net payments (reversal not double counted)');
select tests.eq(((public.dashboard_summary('{}'::jsonb)) -> 'unpaid_supplier_invoices' ->> 'amount_minor')::bigint, 0::bigint,
  'unapproved invoice is not counted as an unpaid approved invoice');
select tests.eq(((public.dashboard_summary(jsonb_build_object('employee_id', tests.id('emp1')))) -> 'recorded' ->> 'count')::int, 2,
  'employee filter applies');
select tests.login(tests.id('emp1'), 'aal1');
select tests.throws('select public.dashboard_summary(''{}'')', 'permission denied');
reset role;

-- -----------------------------------------------------------------------------
-- References are unique and sequential under load
-- -----------------------------------------------------------------------------
set role authenticated;
select tests.login(tests.id('emp1'), 'aal1');
select public.save_expense_draft(null, '{}'::jsonb) from generate_series(1, 50);
reset role;
select tests.eq((select count(distinct reference)::int from public.expenses where organisation_id = tests.id('orgA')),
  (select count(*)::int from public.expenses where organisation_id = tests.id('orgA')), 'references unique');
select tests.eq((select max(reference_number) from public.expenses where organisation_id = tests.id('orgA')),
  (select count(*) from public.expenses where organisation_id = tests.id('orgA')), 'references gap-free');
select tests.eq((select reference from public.expenses where organisation_id = tests.id('orgB') limit 1), null::text,
  'organisation B has its own sequence (no expenses yet)');

\echo 'All security and workflow assertions passed.'
