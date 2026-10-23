-- =============================================================================
-- Sanqo Expense — regression tests for review fixes (0009).
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('rita', 'Rita Owner');
select tests.user('pam', 'Pam Payroll');
select tests.user('sam', 'Sam Staff');
select tests.user('alex', 'Alex Approver');
select tests.company('rita', 'Riverside Rentals', 'GBP', '[
  {"key":"alex","name":"Alex Approver","roles":["approver"]},
  {"key":"sam","name":"Sam Staff","roles":["employee"],"manager":"alex"}]');

-- A custom "Payroll" role with reimbursements.manage but not expenses.view_all
select tests.login('rita');
select public.upsert_custom_role(null, 'payroll', 'Payroll', 'Pays approved claims', array['reimbursements.manage', 'expenses.create_own']);
select tests.logout();
select tests.login('rita');
select tests.put('inv', (public.create_invitation('pam@example.test', 'Pam', array['payroll']) ->> 'invitation_id')::uuid);
select tests.logout();
-- Accept directly with a fresh token (resend returns one)
select tests.login('rita');
create temp table t (token text); grant all on t to authenticated;
insert into t select public.resend_invitation(tests.id('inv')) ->> 'token';
select tests.login('pam', 'aal2');
select public.accept_invitation((select token from t));

select tests.login('sam');
select tests.put('e1', public.save_expense_draft(null, jsonb_build_object('description', 'Van hire', 'expense_date', current_date,
  'amount_minor', 9000, 'category_id', (select id from public.expense_categories where name = 'Travel'))));
select tests.attach('sam', tests.id('e1'));
select public.submit_expense(tests.id('e1'), true);
select tests.login('pam');
select tests.eq((select count(*) from public.expenses where id = tests.id('e1')), 0::bigint, 'payroll cannot see unapproved expenses');
select tests.login('alex');
select public.decide_expense(tests.id('e1'), 'approved', null);
select tests.login('pam');
select tests.eq((select count(*) from public.expenses where id = tests.id('e1')), 1::bigint, 'payroll sees approved expenses to pay');
select tests.ok(public.create_reimbursement_batch(array[tests.id('e1')], null) is not null, 'payroll can batch without view_all');

-- Required approvals never exceed eligible approvers
select tests.login('rita');
select public.upsert_workflow(null, jsonb_build_object('name', 'Two approvers', 'priority', 1, 'min_amount_minor', 1,
  'steps', jsonb_build_array(jsonb_build_object('name', 'Approvers', 'approver_type', 'role', 'role_code', 'approver', 'required_approvals', 3))));
select tests.login('sam');
select tests.put('e2', public.save_expense_draft(null, jsonb_build_object('description', 'Ladder', 'expense_date', current_date,
  'amount_minor', 5000, 'category_id', (select id from public.expense_categories where name = 'Equipment'))));
select tests.attach('sam', tests.id('e2'));
select public.submit_expense(tests.id('e2'), true);
select tests.eq((select required_approvals from public.approval_steps where expense_id = tests.id('e2') and status = 'open'), 1::smallint,
  'required approvals capped at the number of eligible approvers');
select tests.login('alex');
select public.decide_expense(tests.id('e2'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('e2')), 'approved', 'expense not stuck');

-- Workflow references validated
select tests.login('rita');
select tests.throws($$select public.upsert_workflow(null, jsonb_build_object('name', 'Bad', 'category_ids', jsonb_build_array(gen_random_uuid()),
  'steps', jsonb_build_array(jsonb_build_object('approver_type', 'manager'))))$$, 'unknown categories', 'foreign category rejected');

-- Used mileage rates cannot be repriced
select tests.login('sam');
select tests.put('m', public.save_expense_draft(null, jsonb_build_object('expense_type', 'mileage', 'description', 'Site visit',
  'expense_date', current_date, 'mileage', jsonb_build_object('from_place', 'A', 'to_place', 'B', 'distance', 10,
  'rate_id', (select id from public.mileage_rates where vehicle_type = 'car')))));
select public.submit_expense(tests.id('m'), true);
select tests.login('rita');
select tests.throws(format($$select public.upsert_mileage_rate(%L, '{"rate_minor": 50}')$$,
  (select id from public.mileage_rates where vehicle_type = 'car')), 'create a new rate', 'repricing a used rate raises');
select public.upsert_mileage_rate((select id from public.mileage_rates where vehicle_type = 'car'), '{"notes": "Reviewed 2026"}');
select tests.eq((select notes from public.mileage_rates where vehicle_type = 'car'), 'Reviewed 2026', 'notes on a used rate can still change');

-- Read-only workspace blocks cancelling batches
select tests.logout();
update public.subscriptions set trial_ends_at = now() - interval '1 day' where organisation_id = tests.id('org_rita');
select tests.login('pam');
select tests.throws(format($$select public.cancel_batch(%L, 'test')$$, (select id from public.reimbursement_batches limit 1)),
  'read-only', 'cancel_batch respects read-only workspaces');

\echo 'All review-fix assertions passed.'
