-- =============================================================================
-- Sanqo Expense — regression tests for the independent security review (0010).
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- H1 one decision per principal · M1 privileged custom roles need MFA ·
-- M2 routing by the employee's own department + coding flag · M4 invitation limits ·
-- L1 merchant creator hidden · L2 role_permissions scoped · L3 log_export · L6 self-review
-- =============================================================================
select tests.user('kate', 'Kate Owner');
select tests.user('fay', 'Fay Finance');
select tests.user('fred', 'Fred Finance');
select tests.user('mo', 'Mo Manager');
select tests.user('eve', 'Eve Employee');
select tests.user('ian', 'Ian Insights');
select tests.user('olly', 'Olly Other');
select tests.company('kate', 'Kestrel Studio', 'GBP', '[
  {"key":"fay","name":"Fay Finance","roles":["finance_admin"]},
  {"key":"fred","name":"Fred Finance","roles":["finance_admin"]},
  {"key":"mo","name":"Mo Manager","roles":["approver"]},
  {"key":"eve","name":"Eve Employee","roles":["employee"],"manager":"mo"}]');
select tests.company('olly', 'Other Org', 'GBP', '[]');
select tests.logout();
select tests.put('cat_equipment', (select id from public.expense_categories
  where organisation_id = tests.id('org_kate') and name = 'Equipment'));

-- -----------------------------------------------------------------------------
-- H1: a delegate and their delegator cannot both count towards one step
-- -----------------------------------------------------------------------------
select tests.login('kate');
select public.upsert_workflow(null, jsonb_build_object('name', 'Two finance sign-offs', 'priority', 1, 'min_amount_minor', 50000,
  'steps', jsonb_build_array(jsonb_build_object('name', 'Finance', 'approver_type', 'role', 'role_code', 'finance_admin',
  'required_approvals', 2))));
select tests.login('fay');
select public.create_delegation(tests.id('mo'), now() - interval '1 minute', now() + interval '3 days', 'Leave');
select tests.login('eve');
select tests.put('e_h1', public.save_expense_draft(null, jsonb_build_object('description', 'Camera body',
  'expense_date', current_date, 'amount_minor', 90000, 'category_id', tests.id('cat_equipment'))));
select tests.attach('eve', tests.id('e_h1'));
select public.submit_expense(tests.id('e_h1'), true);
select tests.eq((select required_approvals from public.approval_steps where expense_id = tests.id('e_h1') and status = 'open'),
  2::smallint, 'step needs two finance approvals');
select tests.login('mo');
select tests.eq(public.decide_expense(tests.id('e_h1'), 'approved', 'For Fay') ->> 'approvals', '1', 'delegate approval counts once');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e_h1')), 'already decided',
  'delegate cannot approve twice');
select tests.login('fay');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e_h1')), 'already decided',
  'delegator cannot add a second approval after their delegate');
select tests.eq((select status::text from public.expenses where id = tests.id('e_h1')), 'submitted', 'still awaiting the second principal');
select tests.login('fred');
select public.decide_expense(tests.id('e_h1'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('e_h1')), 'approved', 'approved by two distinct principals');
select tests.logout();
select tests.throws(format($$insert into public.approval_decisions (organisation_id, expense_id, step_id, round, decided_by, decision)
  select organisation_id, expense_id, step_id, round, %L, decision from public.approval_decisions
   where expense_id = %L and decided_by = %L$$, tests.id('fay'), tests.id('e_h1'), tests.id('mo')),
  'duplicate key|approval_decisions_one_per_principal', 'unique index backs the rule');

-- -----------------------------------------------------------------------------
-- M1: custom roles with privileged permissions need two-step verification
-- -----------------------------------------------------------------------------
select tests.login('kate');
select tests.put('r_insights', public.upsert_custom_role(null, 'insights', 'Insights', 'Company-wide reporting',
  array['reports.view_all', 'expenses.create_own']));
select tests.put('r_team', public.upsert_custom_role(null, 'team_lead', 'Team lead', 'Team reports only',
  array['reports.view_team', 'expenses.create_own']));
select tests.logout();
select tests.ok((select is_privileged from public.roles where id = tests.id('r_insights')), 'reports.view_all makes a role privileged');
select tests.ok(not (select is_privileged from public.roles where id = tests.id('r_team')), 'team reporting is not privileged');
select tests.login('kate');
create temp table tok (token text); grant all on tok to authenticated;
insert into tok select public.create_invitation('ian@example.test', 'Ian Insights', array['insights']) ->> 'token';
select tests.login('ian', 'aal2');
select public.accept_invitation((select token from tok));
select tests.ok(public.i_have_permission('reports.view_all'), 'privileged custom role works after MFA');
select tests.login('ian', 'aal1');
select tests.ok(not public.i_have_permission('reports.view_all'), 'privileged custom role is withheld without MFA');

-- -----------------------------------------------------------------------------
-- M2: department routing follows the employee's own department; coding differences are flagged
-- -----------------------------------------------------------------------------
select tests.login('kate');
select public.set_feature_enabled('departments', true) where exists (select 1 from public.features where code = 'departments');
select tests.put('d_sales', public.upsert_department(null, 'Sales', true));
select tests.put('d_ops', public.upsert_department(null, 'Operations', true));
select public.update_member(tests.id('eve'), jsonb_build_object('department_id', tests.id('d_ops')));
select tests.put('wf_sales', public.upsert_workflow(null, jsonb_build_object('name', 'Sales fast lane', 'priority', 0,
  'department_ids', jsonb_build_array(tests.id('d_sales')),
  'steps', jsonb_build_array(jsonb_build_object('name', 'Manager', 'approver_type', 'manager')))));
select tests.login('eve');
select tests.put('e_m2', public.save_expense_draft(null, jsonb_build_object('description', 'Tripod',
  'expense_date', current_date, 'amount_minor', 2500, 'category_id', tests.id('cat_equipment'),
  'department_id', tests.id('d_sales'))));
select tests.attach('eve', tests.id('e_m2'));
select public.submit_expense(tests.id('e_m2'), true);
select tests.ok(not exists (select 1 from public.approval_steps where expense_id = tests.id('e_m2') and workflow_id = tests.id('wf_sales')),
  'choosing another department does not select its workflow');
select tests.ok((select flags @> '[{"code":"coding_differs"}]' from public.expenses where id = tests.id('e_m2')),
  'coding to another department is flagged for the approver');

-- -----------------------------------------------------------------------------
-- M4: invitation emails are rate limited per link and per organisation
-- -----------------------------------------------------------------------------
select tests.login('kate');
select tests.put('inv_m4', (public.create_invitation('m4@example.test', 'M Four', array['employee']) ->> 'invitation_id')::uuid);
truncate tok; insert into tok select public.resend_invitation(tests.id('inv_m4')) ->> 'token';
select tests.ok(public.queue_invitation_email(tests.id('inv_m4'), (select token from tok)) is not null, 'first invitation email queued');
select tests.throws(format($$select public.queue_invitation_email(%L, %L)$$, tests.id('inv_m4'), (select token from tok)),
  'sent recently', 'second email within 10 minutes refused');
do $$ begin
  for i in 1..60 loop
    begin
      -- Resends count too (and avoid the plan's seat limit, which would trip first).
      perform public.resend_invitation(tests.id('inv_m4'));
    exception when others then
      if sqlerrm !~ 'Too many invitations' then raise; end if;
      perform tests.ok(i > 40, 'trial organisation is stopped after ~50 invitations a day (stopped at ' || i || ')');
      return;
    end;
  end loop;
  raise exception 'ASSERTION FAILED: invitation rate limit never triggered';
end $$;

-- -----------------------------------------------------------------------------
-- L1, L2, L3, L6
-- -----------------------------------------------------------------------------
select tests.login('eve');
select tests.throws('select created_by from public.merchants limit 1', 'permission denied', 'merchant creator is not readable');
select tests.ok((select count(*) >= 0 from (select id, name from public.merchants) m), 'merchant names remain readable');

select tests.login('olly');
select tests.eq((select count(*) from public.role_permissions where role_id = tests.id('r_insights')), 0::bigint,
  'another organisation cannot read a custom role''s permissions');
select tests.ok((select count(*) > 0 from public.role_permissions rp join public.roles r on r.id = rp.role_id where r.is_system),
  'system role permissions stay readable');

select tests.login('kate');
select tests.throws($$select public.log_export('bad kind!', '{}')$$, 'Invalid export kind', 'export kind validated');
select tests.throws(format($$select public.log_export('expenses', %L::jsonb)$$, jsonb_build_object('x', repeat('a', 5000))),
  'too large', 'export details capped');
select public.log_export('expenses', '{"rows": 3}');

select tests.login('fay');
select tests.put('e_l6a', public.save_expense_draft(null, jsonb_build_object('description', 'Taxi', 'merchant_name', 'Kestrel Cabs',
  'receipt_number', 'K-77', 'expense_date', current_date - 1, 'amount_minor', 1800, 'category_id', tests.id('cat_equipment'))));
select tests.attach('fay', tests.id('e_l6a'), repeat('b', 64));
select public.submit_expense(tests.id('e_l6a'), true);
select tests.put('e_l6b', public.save_expense_draft(null, jsonb_build_object('description', 'Taxi again', 'merchant_name', 'Kestrel Cabs',
  'receipt_number', 'K-77', 'expense_date', current_date - 1, 'amount_minor', 1800, 'category_id', tests.id('cat_equipment'))));
select tests.attach('fay', tests.id('e_l6b'), repeat('b', 64));
select public.submit_expense(tests.id('e_l6b'), true);
select tests.ok((select count(*) > 0 from public.duplicate_flags where expense_id = tests.id('e_l6b')), 'own duplicate flagged');
select tests.throws(format($$select public.review_duplicate(%L, 'not_duplicate', 'Fine')$$,
  (select id from public.duplicate_flags where expense_id = tests.id('e_l6b') limit 1)), 'own expense', 'no self-review of duplicates');
select tests.login('fred');
select public.review_duplicate((select id from public.duplicate_flags where expense_id = tests.id('e_l6b') limit 1), 'not_duplicate', 'Return trip');
select tests.eq((select status::text from public.duplicate_flags where expense_id = tests.id('e_l6b') limit 1), 'not_duplicate',
  'a colleague can review it');

\echo 'All security-review assertions passed.'
