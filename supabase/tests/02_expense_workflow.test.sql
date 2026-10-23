-- =============================================================================
-- Sanqo Expense — expense lifecycle, receipts, duplicates, policies, approvals,
-- multi-step workflows, delegation, visibility, comments and AI quota.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('olga', 'Olga Owner');
select tests.user('mike', 'Mike Manager');
select tests.user('fay', 'Fay Finance');
select tests.user('emma', 'Emma Employee');
select tests.user('eric', 'Eric Employee');
select tests.user('dora', 'Dora Deputy');
select tests.user('nina', 'Nina NoManager');

select tests.company('olga', 'Orbit Labs', 'GBP', '[
  {"key":"mike","name":"Mike Manager","roles":["approver"]},
  {"key":"fay","name":"Fay Finance","roles":["finance_admin"]},
  {"key":"emma","name":"Emma Employee","roles":["employee"],"manager":"mike"},
  {"key":"eric","name":"Eric Employee","roles":["employee"],"manager":"mike"},
  {"key":"dora","name":"Dora Deputy","roles":["approver"]},
  {"key":"nina","name":"Nina NoManager","roles":["employee"]}]');

select tests.logout();
select tests.put('cat_travel', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Travel'));
select tests.put('cat_meals', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Meals & subsistence'));
select tests.put('cat_ent', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Client entertainment'));

-- -----------------------------------------------------------------------------
-- Draft → submission rules
-- -----------------------------------------------------------------------------
select tests.login('emma');
select tests.put('e1', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Train to Leeds for client workshop', 'category_id', tests.id('cat_travel'), 'merchant_name', 'LNER',
  'receipt_number', 'T-1001', 'expense_date', current_date - 2, 'amount_minor', 8640, 'tax_minor', 0)));
select tests.eq((select reference from public.expenses where id = tests.id('e1')), 'EXP-000001', 'permanent reference assigned');
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('e1')), 8640::bigint,
  'base amount equals amount in the base currency');
select tests.eq((select fx_source from public.expenses where id = tests.id('e1')), 'same_currency', 'no conversion needed');
select tests.throws(format($$select public.submit_expense(%L, false)$$, tests.id('e1')), 'confirm', 'confirmation required');
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e1')), 'Attach a receipt',
  'receipt compulsory by default');
select tests.attach('emma', tests.id('e1'), repeat('a', 64));
select tests.put('e_future', public.save_expense_draft(null, jsonb_build_object('description', 'Future', 'expense_date', current_date + 5,
  'amount_minor', 100, 'category_id', tests.id('cat_travel'))));
select tests.attach('emma', tests.id('e_future'));
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e_future')), 'future', 'future dates blocked at submission');
select public.archive_draft(tests.id('e_future'));

select tests.eq(public.submit_expense(tests.id('e1'), true) ->> 'reference', 'EXP-000001', 'expense submitted');
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'submitted', 'status submitted');
select tests.eq((select eligible_user_ids from public.approval_steps where expense_id = tests.id('e1') and status = 'open'),
  array[tests.id('mike')], 'routed to the line manager');
select tests.throws(format($$select public.save_expense_draft(%L, '{"description":"changed"}')$$, tests.id('e1')),
  'no longer be edited', 'submitted expense locked for the employee');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e1')), 'Permission denied',
  'employees cannot approve');
select tests.logout();
select tests.throws(format($$update public.expenses set amount_minor = 1 where id = %L$$, tests.id('e1')), 'locked',
  'trigger locks financial fields even for the table owner');
select tests.throws(format($$delete from public.expenses where id = %L$$, tests.id('e1')), 'cannot be deleted', 'no hard delete');

-- -----------------------------------------------------------------------------
-- Visibility
-- -----------------------------------------------------------------------------
select tests.login('eric');
select tests.eq((select count(*) from public.expenses where id = tests.id('e1')), 0::bigint, 'colleague cannot see the expense');
select tests.eq((select count(*) from public.documents where expense_id = tests.id('e1')), 0::bigint, 'colleague cannot see receipts');
select tests.throws(format($$select public.add_expense_comment(%L, 'Nosy')$$, tests.id('e1')), 'not found', 'colleague cannot comment');
select tests.login('dora');
select tests.eq((select count(*) from public.expenses where id = tests.id('e1')), 0::bigint, 'unassigned approver cannot see it');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e1')), 'not found',
  'unassigned approver cannot decide');
select tests.login('mike');
select tests.eq((select count(*) from public.my_approval_queue), 1::bigint, 'manager sees it in the approval queue');
select tests.eq((select count(*) from public.expense_register where id = tests.id('e1')), 1::bigint, 'manager can open it');
select tests.login('fay');
select tests.eq((select count(*) from public.expenses where id = tests.id('e1')), 1::bigint, 'finance (view all) sees it');
select tests.eq((select count(*) from public.my_approval_queue), 0::bigint, 'finance is not asked to approve line-manager steps');

-- -----------------------------------------------------------------------------
-- Changes requested → resubmit (round 2) → approved
-- -----------------------------------------------------------------------------
select tests.login('mike');
select tests.throws(format($$select public.decide_expense(%L, 'changes_requested', '  ')$$, tests.id('e1')), 'reason',
  'reason required to return an expense');
select public.decide_expense(tests.id('e1'), 'changes_requested', 'Please add the return journey.');
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'changes_requested', 'returned for changes');
select tests.login('emma');
select tests.ok(exists (select 1 from public.notifications where type = 'expense.changes_requested'), 'employee notified');
select public.save_expense_draft(tests.id('e1'), jsonb_build_object(
  'description', 'Train to Leeds and back for client workshop', 'category_id', tests.id('cat_travel'), 'merchant_name', 'LNER',
  'receipt_number', 'T-1001', 'expense_date', current_date - 2, 'amount_minor', 17280));
select public.submit_expense(tests.id('e1'), true);
select tests.eq((select current_round from public.expenses where id = tests.id('e1')), 2::smallint, 'second round');
select tests.login('mike');
select tests.eq(public.decide_expense(tests.id('e1'), 'approved', 'Thanks') ->> 'status', 'approved', 'approved');
select tests.eq((select reimbursement_status::text from public.expenses where id = tests.id('e1')), 'unpaid',
  'personally paid expense awaits reimbursement');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e1')), 'not awaiting',
  'cannot decide twice');
select tests.logout();
select tests.throws(format($$delete from public.approval_decisions where expense_id = %L$$, tests.id('e1')), 'append-only',
  'decisions are permanent');
select tests.eq((select count(*) from public.approval_decisions where expense_id = tests.id('e1')), 2::bigint, 'full decision history kept');

-- -----------------------------------------------------------------------------
-- Comments
-- -----------------------------------------------------------------------------
select tests.login('emma');
select public.add_expense_comment(tests.id('e1'), 'Return ticket attached.');
select tests.login('mike');
select tests.eq((select count(*) from public.expense_comments where expense_id = tests.id('e1')), 1::bigint, 'approver sees comment');
select tests.ok(exists (select 1 from public.notifications where type = 'expense.comment'), 'approver notified of comment');

-- -----------------------------------------------------------------------------
-- Self-approval is impossible; escalation when there is no manager
-- -----------------------------------------------------------------------------
select tests.login('nina');
select tests.put('e_nina', public.save_expense_draft(null, jsonb_build_object('description', 'Stationery', 'category_id',
  (select id from public.expense_categories where name = 'Office supplies'), 'expense_date', current_date, 'amount_minor', 1299)));
select tests.attach('nina', tests.id('e_nina'));
select public.submit_expense(tests.id('e_nina'), true);
select tests.ok((select escalated and eligible_user_ids @> array[tests.id('fay'), tests.id('olga')]
                   from public.approval_steps where expense_id = tests.id('e_nina') and status = 'open'),
  'no manager: escalated to Finance and Company Admins');

select tests.login('fay');
select tests.put('e_fay', public.save_expense_draft(null, jsonb_build_object('description', 'Accounting book', 'category_id',
  (select id from public.expense_categories where name = 'Training & development'), 'expense_date', current_date, 'amount_minor', 3500)));
select tests.attach('fay', tests.id('e_fay'));
select public.submit_expense(tests.id('e_fay'), true);
select tests.ok(not ((select eligible_user_ids from public.approval_steps where expense_id = tests.id('e_fay')
  and status = 'open') @> array[tests.id('fay')]), 'submitter never eligible for their own expense');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e_fay')), 'own expense',
  'finance cannot approve own expense');

-- -----------------------------------------------------------------------------
-- Withdraw before any decision
-- -----------------------------------------------------------------------------
select tests.login('nina');
select public.withdraw_expense(tests.id('e_nina'));
select tests.eq((select status::text from public.expenses where id = tests.id('e_nina')), 'draft', 'withdrawn to draft');
select tests.eq((select count(*) from public.approval_steps where expense_id = tests.id('e_nina') and status = 'open'), 0::bigint,
  'open steps cancelled');

-- -----------------------------------------------------------------------------
-- Duplicates
-- -----------------------------------------------------------------------------
select tests.login('eric');
select tests.put('e_dup', public.save_expense_draft(null, jsonb_build_object(
  'description', 'Same receipt', 'category_id', tests.id('cat_travel'), 'merchant_name', 'lner ',
  'receipt_number', 't 1001', 'expense_date', current_date - 2, 'amount_minor', 17280)));
select tests.attach('eric', tests.id('e_dup'), repeat('a', 64));
select tests.eq((select count(*) from public.check_expense_duplicates(tests.id('e_dup'))), 3::bigint,
  'hash, receipt number and merchant/date/amount all match');
select tests.eq((select count(*) from public.check_expense_duplicates(tests.id('e_dup')) where matched_reference is not null), 0::bigint,
  'employee is not told another person''s reference');
select public.submit_expense(tests.id('e_dup'), true);
select tests.ok((select has_open_duplicate_flag from public.expenses where id = tests.id('e_dup')), 'flagged as possible duplicate');
select tests.login('fay');
select public.review_duplicate((select id from public.duplicate_flags where expense_id = tests.id('e_dup') limit 1), 'confirmed_duplicate', 'Same ticket');
select tests.login('mike');
select public.decide_expense(tests.id('e_dup'), 'rejected', 'Duplicate of EXP-000001');
select tests.eq((select status::text from public.expenses where id = tests.id('e_dup')), 'rejected', 'rejected with reason');

-- -----------------------------------------------------------------------------
-- Policies (module)
-- -----------------------------------------------------------------------------
select tests.login('olga');
select public.upsert_policy(null, jsonb_build_object('name', 'Meals cap', 'rule_type', 'max_amount', 'category_id', tests.id('cat_meals'),
  'threshold_minor', 5000, 'severity', 'block'));
select public.upsert_policy(null, jsonb_build_object('name', 'Entertainment justification', 'rule_type', 'justification_required_over',
  'category_id', tests.id('cat_ent'), 'threshold_minor', 0, 'severity', 'block'));
select public.upsert_policy(null, jsonb_build_object('name', 'Large expenses', 'rule_type', 'max_amount', 'threshold_minor', 100000,
  'severity', 'warn'));
select tests.throws($$select public.upsert_policy(null, '{"name":"Bad","rule_type":"max_amount"}')$$, 'complete the rule',
  'incomplete policy rejected');

select tests.login('emma');
select tests.put('e_meal', public.save_expense_draft(null, jsonb_build_object('description', 'Team dinner', 'category_id',
  tests.id('cat_meals'), 'expense_date', current_date, 'amount_minor', 7500)));
select tests.attach('emma', tests.id('e_meal'));
select tests.ok((select flags::text like '%Meals cap%' from public.expenses where id = tests.id('e_meal')), 'policy flag shown on the draft');
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e_meal')), 'Meals cap', 'blocking policy enforced');

select tests.put('e_ent', public.save_expense_draft(null, jsonb_build_object('description', 'Client lunch', 'category_id',
  tests.id('cat_ent'), 'expense_date', current_date, 'amount_minor', 4200)));
select tests.attach('emma', tests.id('e_ent'));
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e_ent')), 'explain why', 'justification required');
select public.save_expense_draft(tests.id('e_ent'), jsonb_build_object('description', 'Client lunch', 'category_id',
  tests.id('cat_ent'), 'expense_date', current_date, 'amount_minor', 4200, 'justification', 'Contract renewal meeting with Acme'));
select public.submit_expense(tests.id('e_ent'), true);

select tests.put('e_big', public.save_expense_draft(null, jsonb_build_object('description', 'Laptop', 'category_id',
  (select id from public.expense_categories where name = 'Equipment'), 'expense_date', current_date, 'amount_minor', 150000)));
select tests.attach('emma', tests.id('e_big'));
select public.submit_expense(tests.id('e_big'), true);
select tests.ok((select flags @> '[{"code":"max_amount","severity":"warn"}]' from public.expenses where id = tests.id('e_big')),
  'warning policy recorded for approvers');

select tests.login('olga');
select public.set_feature_enabled('expense_policies', false);
select tests.login('emma');
select public.save_expense_draft(tests.id('e_meal'), jsonb_build_object('description', 'Team dinner', 'category_id',
  tests.id('cat_meals'), 'expense_date', current_date, 'amount_minor', 7500));
select public.submit_expense(tests.id('e_meal'), true);
select tests.eq((select status::text from public.expenses where id = tests.id('e_meal')), 'submitted', 'disabled policies module stops enforcement');
select tests.ok((select flags::text like '%Large expenses%' from public.expenses where id = tests.id('e_big')),
  'historical policy flags retained after the module is switched off');
select tests.login('olga');
select public.set_feature_enabled('expense_policies', true);

-- -----------------------------------------------------------------------------
-- Multi-step workflow (advanced approvals) + delegation
-- -----------------------------------------------------------------------------
select tests.login('olga');
select tests.put('wf_big', public.upsert_workflow(null, jsonb_build_object('name', 'Over £1,000', 'priority', 10,
  'min_amount_minor', 100000, 'steps', jsonb_build_array(
    jsonb_build_object('name', 'Manager', 'approver_type', 'manager'),
    jsonb_build_object('name', 'Finance', 'approver_type', 'role', 'role_code', 'finance_admin')))));
select tests.throws($$select public.upsert_workflow(null, '{"name":"Bad","steps":[{"approver_type":"role","role_code":"nope"}]}')$$,
  'Unknown role', 'workflow roles validated');

select tests.login('emma');
select tests.put('e_laptop', public.save_expense_draft(null, jsonb_build_object('description', 'Workstation', 'category_id',
  (select id from public.expense_categories where name = 'Equipment'), 'expense_date', current_date, 'amount_minor', 250000)));
select tests.attach('emma', tests.id('e_laptop'));
select tests.eq((public.submit_expense(tests.id('e_laptop'), true) ->> 'steps')::int, 2, 'two-step workflow selected by amount');

-- Mike delegates to Dora for a week
select tests.login('mike');
select tests.throws(format($$select public.create_delegation(%L, now(), now() + interval '7 days', 'Holiday')$$, tests.id('emma')),
  'active approver', 'delegate must be an approver');
select tests.put('deleg', public.create_delegation(tests.id('dora'), now() - interval '1 minute', now() + interval '7 days', 'Holiday'));
select tests.login('dora');
select tests.eq((select count(*) from public.my_approval_queue where id = tests.id('e_laptop') and via_delegation), 1::bigint,
  'delegate sees the delegated approval');
select public.decide_expense(tests.id('e_laptop'), 'approved', 'Approved for Mike');
select tests.eq((select on_behalf_of from public.approval_decisions where expense_id = tests.id('e_laptop')), tests.id('mike'),
  'decision records on whose behalf');
select tests.eq((select name from public.approval_steps where expense_id = tests.id('e_laptop') and status = 'open'), 'Finance',
  'second step opened');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('e_laptop')), 'not an approver',
  'delegation does not cover the Finance step');
select tests.login('fay');
select public.decide_expense(tests.id('e_laptop'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('e_laptop')), 'approved', 'approved after both steps');

select tests.login('mike');
select public.revoke_delegation(tests.id('deleg'));
select tests.login('olga');
select public.set_feature_enabled('advanced_approvals', false);
select tests.login('emma');
select tests.put('e_laptop2', public.save_expense_draft(null, jsonb_build_object('description', 'Monitor arm', 'category_id',
  (select id from public.expense_categories where name = 'Equipment'), 'expense_date', current_date, 'amount_minor', 120000)));
select tests.attach('emma', tests.id('e_laptop2'));
select tests.eq((public.submit_expense(tests.id('e_laptop2'), true) ->> 'steps')::int, 1,
  'without advanced approvals only the default single step is used');
select tests.login('olga');
select public.set_feature_enabled('advanced_approvals', true);

-- -----------------------------------------------------------------------------
-- Reopen and documents on drafts
-- -----------------------------------------------------------------------------
select tests.login('mike');
select tests.throws(format($$select public.reopen_expense(%L, 'Wrong project')$$, tests.id('e1')), 'Permission denied',
  'approvers cannot reopen approved expenses');
select tests.login('fay');
select public.reopen_expense(tests.id('e1'), 'Wrong cost centre');
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'changes_requested', 'reopened by finance');

select tests.login('emma');
select tests.put('e_doc', public.save_expense_draft(null, '{"description":"Draft with wrong file"}'));
select tests.put('d_wrong', tests.attach('emma', tests.id('e_doc')));
select tests.ok(public.delete_draft_document(tests.id('d_wrong')) like '%.pdf', 'wrong file removed from an unsubmitted draft');
select tests.throws(format($$select public.delete_draft_document(%L)$$,
  (select id from public.documents where expense_id = tests.id('e1') limit 1)), 'kept permanently',
  'documents on submitted expenses cannot be removed');

-- -----------------------------------------------------------------------------
-- AI extraction quota and receipt mismatch flag
-- -----------------------------------------------------------------------------
select tests.logout();
update public.plans set limits = jsonb_set(limits, '{ai_extractions_per_month}', '2') where code = 'trial';
select tests.service();
select public.consume_ai_quota(tests.id('emma'), tests.id('org_olga'));
select public.consume_ai_quota(tests.id('emma'), tests.id('org_olga'));
select tests.throws(format($$select public.consume_ai_quota(%L, %L)$$, tests.id('emma'), tests.id('org_olga')), 'Monthly limit',
  'monthly AI quota enforced');
select tests.throws(format($$select public.consume_ai_quota(%L, %L)$$, tests.id('emma'), gen_random_uuid()), 'Permission denied',
  'quota cannot be consumed for another organisation');
select public.record_extraction(tests.id('emma'), tests.id('org_olga'), (select id from public.documents where expense_id = tests.id('e1') limit 1),
  'succeeded', 'anthropic', 'test', '{"total_minor": 17000, "currency": "GBP"}', null);
select tests.logout();
select tests.login('emma');
select public.save_expense_draft(tests.id('e1'), jsonb_build_object(
  'description', 'Train to Leeds and back for client workshop', 'category_id', tests.id('cat_travel'), 'merchant_name', 'LNER',
  'receipt_number', 'T-1001', 'expense_date', current_date - 2, 'amount_minor', 17280));
select tests.ok((select flags @> '[{"code":"amount_differs"}]' from public.expenses where id = tests.id('e1')),
  'amount differing from the AI-read receipt total is flagged');

-- Audit trail covers the lifecycle
select tests.login('olga');
select tests.ok((select count(*) from public.audit_logs where entity_id = tests.id('e1')::text) >= 6, 'expense lifecycle audited');
select tests.eq(public.verify_audit_chain() ->> 'intact', 'true', 'audit chain intact after a busy workflow');

\echo 'All expense workflow assertions passed.'
