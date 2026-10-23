-- =============================================================================
-- NTS Flow database tests — administration, invitations, retention, exports.
-- Language: PostgreSQL. Runs after 01 (reuses its fixtures and tests.* helpers).
-- =============================================================================
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- Bootstrap is service-role only and only once per organisation
select tests.login(tests.id('ho'), 'aal2');
select tests.throws($q$select public.bootstrap_super_admin(gen_random_uuid(), 'x@y.z', 'X', 'Org', 'nts')$q$, 'service role');
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
insert into auth.users (email) values ('second.admin@nts.test');
select tests.throws(format($q$select public.bootstrap_super_admin(%L, 'second.admin@nts.test', 'Second', 'NTS', 'nts')$q$,
  (select id from auth.users where email = 'second.admin@nts.test')), 'already has a Super Admin');

-- Invitations: Head Office can invite standard employees but not privileged roles
insert into auth.users (email) values ('invitee1@nts.test'), ('invitee2@nts.test');
insert into tests.ids select 'inv1', id from auth.users where email = 'invitee1@nts.test';
insert into tests.ids select 'inv2', id from auth.users where email = 'invitee2@nts.test';
set role authenticated;
select tests.login(tests.id('ho'), 'aal2');
select public.provision_invited_user(tests.id('inv1'), 'invitee1@nts.test',
  'Invitee One', '{employee}', 'Driver');
select tests.eq((select status::text from public.user_profiles where id = tests.id('inv1')), 'invited', 'invited profile created');
select tests.throws(format($q$select public.provision_invited_user(%L, 'invitee2@nts.test', 'Two', '{head_office_admin}', null)$q$,
  tests.id('inv2')), 'not allowed to grant');
select tests.throws($q$select public.provision_invited_user(gen_random_uuid(), 'ghost@nts.test', 'Ghost', '{employee}', null)$q$, 'Invitation not found');
select tests.login(tests.id('emp1'), 'aal1');
select tests.throws(format($q$select public.provision_invited_user(%L, 'invitee2@nts.test', 'Two', '{employee}', null)$q$,
  tests.id('inv2')), 'permission denied');
-- Invited users become active on first sign-in
select tests.login(tests.id('inv1'), 'aal1');
select public.touch_last_login();
select tests.eq((select status::text from public.user_profiles where id = tests.id('inv1')), 'active', 'first sign-in activates');

-- Settings administration
select tests.login(tests.id('ho'), 'aal2');
select tests.throws(format($q$select public.upsert_category(%L, 'Other', null, 1000, false)$q$, tests.id('cat_other')), 'must remain available');
select public.upsert_category(null, 'Training & Courses', null, 85, true);
select tests.eq((select count(*)::int from public.expense_categories where organisation_id = tests.id('orgA') and is_active), 10, 'category added');
select tests.throws($q$select public.update_application_settings('{"max_upload_mb": 20}')$q$, 'permission denied');
select tests.login(tests.id('admin'), 'aal2');
select public.update_application_settings('{"max_upload_mb": 20, "approval_policy_confirmed": true}');
select tests.eq((select max_upload_mb from public.application_settings where organisation_id = tests.id('orgA')), 20, 'settings updated by super admin');
select tests.throws($q$select public.upsert_approval_rule(null, 'Bad', 0, null, '{employee}', 1::smallint, 1, true)$q$, 'cannot approve');

-- Export auditing
select tests.login(tests.id('emp1'), 'aal1');
select tests.throws($q$select public.log_export('report_csv', '{}')$q$, 'permission denied');
select tests.login(tests.id('fin'), 'aal2');
select public.log_export('report_csv', '{"type":"register"}');
reset role;
select tests.eq((select count(*)::int from public.audit_logs where event = 'export.report_csv' and actor_id = tests.id('fin')), 1, 'export audited');

-- Extraction results can only be recorded by the document owner
set role authenticated;
select tests.login(tests.id('emp2'), 'aal1');
select tests.throws(format($q$select public.record_extraction(%L, %L, 'succeeded', 'anthropic', 'm', '{}', null)$q$,
  tests.id('emp2'), (select id from public.documents where expense_id = tests.id('e1') limit 1)), 'permission denied');
reset role;


-- Corrections that change the amount restart approval under the right rule
set role authenticated;
select tests.login(tests.id('admin'), 'aal2');
select public.correct_expense(tests.id('e_fin'), '{"amount_minor": 200000}', 'Receipt total misread by employee');
select tests.eq((select required_approvals::int from public.approval_requests where expense_id = tests.id('e_fin') and is_open), 2,
  'amount correction re-routes to the higher approval tier');
select tests.eq((select count(*)::int from public.approval_requests where expense_id = tests.id('e_fin') and is_open), 1, 'one open approval round');
select tests.throws(format($q$select public.correct_expense(%L, '{"site_id": "%s"}', 'Wrong organisation site')$q$,
  tests.id('e_fin'), gen_random_uuid()), 'Invalid category or location');
select tests.throws(format($q$select public.correct_expense(%L, '{"net_minor": 1, "vat_minor": 1}', 'Net does not add up')$q$, tests.id('e_fin')),
  'Net amount plus VAT');

-- Assignments follow the management hierarchy
select tests.login(tests.id('ho'), 'aal2');
select tests.throws(format($q$select public.set_user_assignments(%L, '[]')$q$, tests.id('fin')), 'Only a Super Admin');
select tests.throws(format($q$select public.set_user_assignments(%L, '[]')$q$, tests.id('ho')), 'own access');
select public.set_user_assignments(tests.id('emp1'), jsonb_build_array(jsonb_build_object('site_id', tests.id('s1'), 'scope', 'member')));
reset role;

-- -----------------------------------------------------------------------------
-- Retention: candidates and lawful destruction (Super Admin only, audited)
-- -----------------------------------------------------------------------------
do $$
declare v uuid;
begin
  perform tests.login(tests.id('emp1'), 'aal1');
  v := public.save_expense_draft(null, jsonb_build_object('description', 'Old 2015 expense', 'category_id', tests.id('cat_other'),
        'purchase_date', '2015-06-01', 'amount_minor', 1000, 'paid_by', 'employee'));
  insert into tests.ids values ('old', v);
  insert into storage.objects (bucket_id, name) values ('documents', tests.id('orgA') || '/' || v || '/old.jpg');
  perform tests.register_doc(tests.id('emp1'), v, tests.id('orgA') || '/' || v || '/old.jpg', 'old.jpg', 'image/jpeg', 100, repeat('9f', 32), null, 'receipt');
  perform public.submit_expense(v, true);
  perform tests.login(tests.id('ho'), 'aal2');
  perform public.decide_expense(v, 'rejected', 'Out of policy');
end $$;

set role authenticated;
select tests.login(tests.id('ho'), 'aal2');
select tests.throws('select * from public.retention_candidates()', 'permission denied');
select tests.login(tests.id('admin'), 'aal2');
select tests.eq((select count(*)::int from public.retention_candidates() where expense_id = tests.id('old')), 1, 'old rejected expense is a retention candidate');
select tests.eq((select count(*)::int from public.retention_candidates() where expense_id = tests.id('e1')), 0, 'recent records are not candidates');
select tests.throws(format($q$select public.purge_expense_records(%L, 'too short')$q$, tests.id('old')), 'detailed reason');
select tests.throws(format($q$select public.purge_expense_records(%L, 'Retention period ended — approved by directors')$q$, tests.id('e1')),
  'not reached the end');
select tests.eq((select cardinality(public.purge_expense_records(tests.id('old'), 'Retention period ended — approved by directors'))), 1,
  'purge returns storage paths to delete');
reset role;
select tests.eq((select count(*)::int from public.expenses where id = tests.id('old')), 0, 'expense destroyed');
select tests.eq((select count(*)::int from public.documents where expense_id = tests.id('old')), 0, 'document rows destroyed');
select tests.eq((select count(*)::int from public.audit_logs where event = 'retention.purged' and entity_id = tests.id('old')::text
  and before_data -> 'documents' -> 0 ->> 'sha256' = repeat('9f', 32)), 1, 'destruction audited with document hash');
-- The purge flag does not leak beyond the function
select tests.throws('delete from public.payments', 'append-only');

-- -----------------------------------------------------------------------------
-- Roles: Finance merged into Head Office; exactly one Super Admin
-- -----------------------------------------------------------------------------
select tests.eq((select count(*)::int from public.roles where code = 'finance'), 0, 'separate Finance role removed');
select tests.eq((select count(*)::int from public.role_permissions rp join public.roles r on r.id = rp.role_id
  where r.code = 'head_office_admin' and rp.permission_code in ('payments.record','expenses.classify','expenses.correct','classifications.manage')), 4,
  'Head Office has the former Finance permissions');
select tests.eq((select count(*)::int from public.user_roles ur join public.roles r on r.id = ur.role_id
  where ur.organisation_id = tests.id('orgA') and r.code = 'super_admin'), 1, 'exactly one Super Admin');
set role authenticated;
select tests.login(tests.id('admin'), 'aal2');
select tests.throws(format($q$select public.set_user_roles(%L, '{super_admin}')$q$, tests.id('ho')), 'only be one Super Admin');
select tests.login(tests.id('ho'), 'aal2');
select tests.throws(format($q$select public.transfer_super_admin(%L)$q$, tests.id('ho')), 'permission denied');
select tests.login(tests.id('admin'), 'aal2');
select tests.throws(format($q$select public.transfer_super_admin(%L)$q$, tests.id('emp2')), 'active account');
select public.transfer_super_admin(tests.id('ho'));
reset role;
select tests.eq((select ur.user_id from public.user_roles ur join public.roles r on r.id = ur.role_id
  where ur.organisation_id = tests.id('orgA') and r.code = 'super_admin'), tests.id('ho'), 'Super Admin transferred');
select tests.eq((select count(*)::int from public.user_roles ur join public.roles r on r.id = ur.role_id
  where ur.user_id = tests.id('admin') and r.code = 'head_office_admin'), 1, 'previous Super Admin keeps Head Office access');
select tests.throws(format($q$insert into public.user_roles (user_id, organisation_id, role_id)
  select %L, %L, id from public.roles where code = 'super_admin'$q$, tests.id('admin'), tests.id('orgA')), 'only be one Super Admin');

\echo 'All administration and retention assertions passed.'
