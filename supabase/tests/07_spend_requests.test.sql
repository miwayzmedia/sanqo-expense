-- =============================================================================
-- Sanqo Expense — pre-spend requests: drafts, state machine, routing, decisions,
-- delegation, budget commitments, linked expenses, over-spend policy, expiry,
-- currency/rounding and tenant isolation.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('olga', 'Olga Owner');
select tests.user('fay', 'Fay Finance');
select tests.user('mike', 'Mike Manager');
select tests.user('dora', 'Dora Deputy');
select tests.user('emma', 'Emma Employee');
select tests.user('eric', 'Eric Employee');
select tests.user('nina', 'Nina NoManager');
select tests.user('zed', 'Zed Elsewhere');
select tests.company('olga', 'Orbit Labs', 'GBP', '[
  {"key":"fay","name":"Fay Finance","roles":["finance_admin"]},
  {"key":"mike","name":"Mike Manager","roles":["approver"]},
  {"key":"dora","name":"Dora Deputy","roles":["approver"]},
  {"key":"emma","name":"Emma Employee","roles":["employee"],"manager":"mike"},
  {"key":"eric","name":"Eric Employee","roles":["employee"],"manager":"mike"},
  {"key":"nina","name":"Nina NoManager","roles":["employee"]}]');
select tests.company('zed', 'Zenith Other', 'GBP', '[]');
select tests.logout();
select tests.put('cat_eq', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Equipment'));
select tests.put('cat_sw', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Software & subscriptions'));
select tests.service();
select public.import_reference_rates('EUR', current_date - 1, 'ECB', '{"GBP": 0.8571, "JPY": 162.4}');

-- -----------------------------------------------------------------------------
-- Drafts and the state machine
-- -----------------------------------------------------------------------------
select tests.login('emma');
select tests.put('r1', public.save_spend_request(null, jsonb_build_object('title', 'Laptop for new starter',
  'justification', 'Replacement for a failed machine; needed for client work.', 'amount_minor', 150000,
  'category_id', tests.id('cat_eq'), 'expected_date', current_date + 5, 'merchant_name', 'Dell', 'priority', 'high')));
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'draft', 'request created as a draft');
select tests.ok((select reference from public.spend_requests where id = tests.id('r1')) ~ '^SR-\d{6}$', 'reference allocated SR-000001 style');
select tests.throws(format($$update public.spend_requests set status = 'approved' where id = %L$$, tests.id('r1')),
  'permission denied', 'clients cannot write statuses directly');
select public.save_spend_request(tests.id('r1'), jsonb_build_object('title', 'Laptop for new starter',
  'justification', 'too short', 'amount_minor', 150000, 'category_id', tests.id('cat_eq'), 'expected_date', current_date + 5,
  'merchant_name', 'Dell', 'priority', 'high'));
select tests.throws(format($$select public.submit_spend_request(%L)$$, tests.id('r1')), 'business reason', 'justification is required');
select public.save_spend_request(tests.id('r1'), jsonb_build_object('title', 'Laptop for new starter',
  'justification', 'Replacement for a failed machine; needed for client work.', 'amount_minor', 150000,
  'category_id', tests.id('cat_eq'), 'expected_date', current_date + 5, 'merchant_name', 'Dell', 'priority', 'high'));
select tests.eq((select amount_minor from public.spend_requests where id = tests.id('r1')), 150000::bigint, 'draft edited');

select tests.login('eric');
select tests.eq((select count(*) from public.spend_requests where id = tests.id('r1')), 0::bigint, 'colleagues cannot see a draft');
select tests.throws(format($$select public.save_spend_request(%L, '{"title":"x"}')$$, tests.id('r1')), 'not found', 'colleagues cannot edit');
select tests.login('zed');
select tests.throws(format($$select public.save_spend_request(%L, '{"title":"x"}')$$, tests.id('r1')), 'not found', 'other tenants cannot edit');

-- Superuser checks of the trigger (no function can skip it either).
select tests.logout();
select tests.throws(format($$update public.spend_requests set status = 'approved' where id = %L$$, tests.id('r1')),
  'Invalid spending request status change draft -> approved', 'state machine rejects draft -> approved');

-- -----------------------------------------------------------------------------
-- Default routing: line manager; Finance from a threshold
-- -----------------------------------------------------------------------------
select tests.login('olga');
select public.update_spend_request_settings('{"finance_from_minor": 100000, "validity_days": 30}');
select tests.login('emma');
select tests.eq((public.submit_spend_request(tests.id('r1')) ->> 'steps')::int, 2, 'manager + Finance (over the threshold)');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'submitted', 'submitted');
select tests.throws(format($$select public.save_spend_request(%L, '{"title":"changed"}')$$, tests.id('r1')), 'no longer be edited',
  'submitted requests are locked');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r1')), 'permission denied|own',
  'requesters cannot approve (employees lack approve)');
select tests.login('mike');
select tests.ok(exists (select 1 from public.notifications where type = 'spend_request.approval_requested'), 'manager notified');
select tests.eq((select count(*) from public.my_spend_request_queue where id = tests.id('r1')), 1::bigint, 'in the manager queue');
select tests.login('dora');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r1')), 'not found|not an approver',
  'another approver cannot decide a step that is not theirs');
select tests.login('zed');
select tests.eq((select count(*) from public.spend_request_register where id = tests.id('r1')), 0::bigint, 'invisible to other tenants');
select tests.login('mike');
select tests.eq(public.decide_spend_request(tests.id('r1'), 'approved', null) ->> 'status', 'pending_approval', 'manager approved; Finance next');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r1')), 'not an approver',
  'manager cannot also approve the Finance step');
select tests.login('fay');
select tests.throws(format($$select public.decide_spend_request(%L, 'rejected', '')$$, tests.id('r1')), 'reason', 'rejection needs a reason');
select tests.eq(public.decide_spend_request(tests.id('r1'), 'approved', 'OK within budget') ->> 'status', 'approved', 'Finance approved');
select tests.eq((select approved_amount_minor from public.spend_requests where id = tests.id('r1')), 150000::bigint, 'approved amount set');
select tests.eq((select valid_until from public.spend_requests where id = tests.id('r1')), current_date + 35, 'valid for 30 days after the expected date');
select tests.eq((select count(*) from public.spend_commitments where request_id = tests.id('r1')), 1::bigint, 'one commitment');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r1')), 'not awaiting',
  'a second approval cannot create another commitment');
select tests.logout();
select tests.throws(format($$insert into public.spend_commitments (organisation_id, request_id, currency, amount_minor) values (%L, %L, 'GBP', 1)$$,
  tests.id('org_olga'), tests.id('r1')), 'duplicate key', 'the database refuses duplicate commitments');
select tests.throws(format($$update public.spend_requests set approved_amount_minor = 999999 where id = %L$$, tests.id('r1')),
  'cannot be changed', 'approved amount is immutable');

-- -----------------------------------------------------------------------------
-- Budget commitments, linked expenses, no double counting
-- -----------------------------------------------------------------------------
select tests.login('fay');
select tests.put('b_org', public.upsert_budget(null, jsonb_build_object('name', 'Company FY', 'scope_type', 'organisation',
  'period_start', current_date - 30, 'period_end', current_date + 300, 'amount_minor', 500000, 'alert_threshold_pct', 80,
  'over_budget_action', 'warn')));
select tests.eq((select request_committed_minor from public.budget_status() where budget_id = tests.id('b_org')), 150000::bigint,
  'approved request reserved in the budget');
select tests.eq((select remaining_minor from public.budget_status() where budget_id = tests.id('b_org')), 350000::bigint,
  'available = budget - actual - committed');
select tests.eq((select count(*) from public.budget_commitments(tests.id('b_org'))), 1::bigint, 'Finance sees the commitment list');

select tests.login('emma');
select tests.throws(format($$select * from public.budget_commitments(%L)$$, tests.id('b_org')), 'permission denied', 'employees cannot list commitments');
select tests.put('e1', public.create_expense_from_request(tests.id('r1')));
select tests.eq((select spend_request_id from public.expenses where id = tests.id('e1')), tests.id('r1'), 'expense linked to the request');
select tests.eq((select amount_minor from public.expenses where id = tests.id('e1')), 150000::bigint, 'pre-filled with the remaining amount');
select tests.eq((select status::text from public.expenses where id = tests.id('e1')), 'draft', 'normal expense draft');
select tests.ok((select flags @> '[{"code":"pre_approved"}]' from public.expenses where id = tests.id('e1')), 'draft shows the pre-approval');
select public.save_expense_draft(tests.id('e1'), jsonb_build_object('description', 'Laptop (part 1: base unit)',
  'category_id', tests.id('cat_eq'), 'expense_date', current_date, 'amount_minor', 60000, 'merchant_name', 'Dell'));
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e1')), 'receipt', 'receipt rules still apply');
select tests.attach('emma', tests.id('e1'));
select public.submit_expense(tests.id('e1'), true);
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'partially_used', 'partially used');
select tests.ok((select flags @> '[{"code":"pre_approved"}]' from public.expenses where id = tests.id('e1')), 'approvers see the pre-approval');
select tests.eq((select count(*) from public.approval_steps where expense_id = tests.id('e1')), 1::bigint,
  'linked expenses still go through expense approval');
select tests.login('fay');
select tests.eq((select committed_minor from public.budget_status() where budget_id = tests.id('b_org')), 60000::bigint, 'actual spend 600');
select tests.eq((select request_committed_minor from public.budget_status() where budget_id = tests.id('b_org')), 90000::bigint,
  'commitment reduced by exactly the claim');
select tests.eq((select remaining_minor from public.budget_status() where budget_id = tests.id('b_org')), 350000::bigint,
  'available unchanged: no double counting');

select tests.login('emma');
select tests.put('e2', public.create_expense_from_request(tests.id('r1')));
select tests.eq((select amount_minor from public.expenses where id = tests.id('e2')), 90000::bigint, 'second claim pre-filled with what is left');
select public.save_expense_draft(tests.id('e2'), jsonb_build_object('description', 'Laptop (part 2: dock and screen)',
  'category_id', tests.id('cat_eq'), 'expense_date', current_date, 'amount_minor', 90000, 'merchant_name', 'Dell'));
select tests.attach('emma', tests.id('e2'));
select public.submit_expense(tests.id('e2'), true);
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'fully_used', 'fully used');
select tests.eq((select outstanding_base_minor from public.spend_request_register where id = tests.id('r1')), 0::bigint, 'nothing outstanding');
select tests.throws(format($$select public.create_expense_from_request(%L)$$, tests.id('r1')), 'Only approved requests with money left',
  'no more claims once fully used');
select tests.throws(format($$select public.withdraw_spend_request(%L, 'no')$$, tests.id('r1')), 'no longer be withdrawn',
  'cannot withdraw a used approval');

-- A rejected claim gives the money back to the request.
select tests.login('mike');
select public.decide_expense(tests.id('e2'), 'rejected', 'Dock not needed');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'partially_used', 'back to partially used');
select tests.eq((select remaining_minor from public.spend_request_register where id = tests.id('r1')), 90000::bigint, 'remaining restored');
select public.decide_expense(tests.id('e1'), 'approved', null);
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'partially_used', 'approving a claim keeps usage');

-- Finance ends the approval early: the rest is released.
select tests.login('fay');
select tests.throws(format($$select public.end_spend_request(%L, '')$$, tests.id('r1')), 'reason', 'ending needs a reason');
select public.end_spend_request(tests.id('r1'), 'Project cancelled');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r1')), 'expired', 'ended');
select tests.eq((select released_minor from public.spend_commitments where request_id = tests.id('r1')), 90000::bigint, 'released what was left');
select tests.eq((select request_committed_minor from public.budget_status() where budget_id = tests.id('b_org')), 0::bigint,
  'released commitments leave the budget');
select tests.login('emma');
select tests.ok(exists (select 1 from public.notifications where type = 'spend_request.expired'), 'requester told the approval ended');

-- -----------------------------------------------------------------------------
-- Changes requested, resubmission, rejection, withdrawal
-- -----------------------------------------------------------------------------
select tests.login('eric');
select tests.put('r2', public.save_spend_request(null, jsonb_build_object('title', 'Conference ticket', 'justification',
  'Industry conference with three client meetings.', 'amount_minor', 45000, 'category_id', tests.id('cat_sw'),
  'expected_date', current_date + 20)));
select public.submit_spend_request(tests.id('r2'));
select tests.login('mike');
select public.decide_spend_request(tests.id('r2'), 'changes_requested', 'Add the agenda please');
select tests.login('eric');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r2')), 'changes_requested', 'returned');
select public.save_spend_request(tests.id('r2'), jsonb_build_object('title', 'Conference ticket', 'justification',
  'Industry conference with three client meetings. Agenda attached.', 'amount_minor', 45000, 'category_id', tests.id('cat_sw'),
  'expected_date', current_date + 20));
select tests.eq((public.submit_spend_request(tests.id('r2')) ->> 'round')::int, 2, 'resubmitted as round 2');
select public.add_spend_request_comment(tests.id('r2'), 'Agenda is in the notes.');
select tests.login('mike');
select public.decide_spend_request(tests.id('r2'), 'rejected', 'Not this year');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r2')), 'rejected', 'rejected');
select tests.eq((select count(*) from public.spend_commitments where request_id = tests.id('r2')), 0::bigint, 'no commitment when rejected');
select tests.eq((select count(*) from public.spend_request_comments where request_id = tests.id('r2')), 1::bigint, 'approver sees comments');

select tests.login('eric');
select tests.put('r3', public.save_spend_request(null, jsonb_build_object('title', 'Team lunch', 'justification',
  'Quarterly team lunch for the project team.', 'amount_minor', 20000, 'category_id', tests.id('cat_sw'), 'expected_date', current_date + 2)));
select public.submit_spend_request(tests.id('r3'));
select public.withdraw_spend_request(tests.id('r3'), 'Postponed');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r3')), 'withdrawn', 'withdrawn while awaiting');
select tests.eq((select count(*) from public.spend_request_steps where request_id = tests.id('r3') and status = 'open'), 0::bigint, 'steps closed');
select tests.login('mike');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r3')), 'not awaiting', 'withdrawn requests cannot be approved');

-- Approved and unused: withdrawing releases the commitment.
select tests.login('eric');
select tests.put('r4', public.save_spend_request(null, jsonb_build_object('title', 'Monitor', 'justification',
  'Second screen for design review work.', 'amount_minor', 25000, 'category_id', tests.id('cat_eq'), 'expected_date', current_date + 1)));
select public.submit_spend_request(tests.id('r4'));
select tests.login('mike');
select public.decide_spend_request(tests.id('r4'), 'approved', null);
select tests.login('eric');
select public.withdraw_spend_request(tests.id('r4'), 'Bought by IT instead');
select tests.eq((select status from public.spend_commitments where request_id = tests.id('r4')), 'released', 'commitment released on withdrawal');

-- -----------------------------------------------------------------------------
-- Over-spend policy and tolerance
-- -----------------------------------------------------------------------------
select tests.login('eric');
select tests.put('r5', public.save_spend_request(null, jsonb_build_object('title', 'Keyboard', 'justification',
  'Ergonomic keyboard recommended by occupational health.', 'amount_minor', 10000, 'category_id', tests.id('cat_eq'),
  'expected_date', current_date)));
select public.submit_spend_request(tests.id('r5'));
select tests.login('mike');
select public.decide_spend_request(tests.id('r5'), 'approved', null);
select tests.login('olga');
select public.update_spend_request_settings('{"tolerance_pct": 10, "overspend_action": "block"}');
select tests.login('eric');
select tests.put('e5', public.create_expense_from_request(tests.id('r5')));
select public.save_expense_draft(tests.id('e5'), jsonb_build_object('description', 'Keyboard', 'category_id', tests.id('cat_eq'),
  'expense_date', current_date, 'amount_minor', 11001, 'merchant_name', 'Logi'));
select tests.attach('eric', tests.id('e5'));
select tests.ok((select flags @> '[{"code":"over_pre_approval","severity":"block"}]' from public.expenses where id = tests.id('e5')),
  'draft warns it is over the limit');
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('e5')), 'over the amount approved', '110.01 > 100 + 10% is blocked');
select public.save_expense_draft(tests.id('e5'), jsonb_build_object('description', 'Keyboard', 'category_id', tests.id('cat_eq'),
  'expense_date', current_date, 'amount_minor', 11000, 'merchant_name', 'Logi'));
select public.submit_expense(tests.id('e5'), true);
select tests.ok((select flags @> '[{"code":"over_pre_approval","severity":"block"}]' from public.expenses where id = tests.id('e5')) is false
  and (select flags @> '[{"code":"pre_approved"}]' from public.expenses where id = tests.id('e5')), 'exactly at the tolerance is allowed');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r5')), 'fully_used', 'over 100% = fully used');
select tests.eq((select outstanding_base_minor from public.spend_request_register where id = tests.id('r5')), 0::bigint,
  'over-claim never makes the commitment negative');
select tests.login('olga');
select public.update_spend_request_settings('{"tolerance_pct": 0, "overspend_action": "warn"}');

-- Linking someone else's request is refused.
select tests.login('emma');
select tests.put('e_other', public.save_expense_draft(null, jsonb_build_object('description', 'x')));
select tests.throws(format($$select public.link_expense_to_request(%L, %L)$$, tests.id('e_other'), tests.id('r5')), 'not found',
  'cannot claim a colleague''s approval');

-- -----------------------------------------------------------------------------
-- Escalation, delegation and request workflows
-- -----------------------------------------------------------------------------
select tests.login('olga');
select public.update_spend_request_settings('{"finance_from_minor": ""}');
select tests.login('nina');
select tests.put('r6', public.save_spend_request(null, jsonb_build_object('title', 'Training course', 'justification',
  'Accredited course required for the new compliance role.', 'amount_minor', 80000, 'category_id', tests.id('cat_sw'),
  'expected_date', current_date + 10)));
select public.submit_spend_request(tests.id('r6'));
select tests.ok((select escalated from public.spend_request_steps where request_id = tests.id('r6') and status = 'open'),
  'no manager: escalated to Finance and Company Admins');
select tests.login('fay');
select public.decide_spend_request(tests.id('r6'), 'approved', null);

select tests.login('mike');
select public.create_delegation(tests.id('dora'), now() - interval '1 minute', now() + interval '3 days', 'Leave');
select tests.login('emma');
select tests.put('r7', public.save_spend_request(null, jsonb_build_object('title', 'Headset', 'justification',
  'Noise-cancelling headset for client calls.', 'amount_minor', 12000, 'category_id', tests.id('cat_eq'), 'expected_date', current_date)));
select public.submit_spend_request(tests.id('r7'));
select tests.login('dora');
select tests.eq((select count(*) from public.my_spend_request_queue where id = tests.id('r7') and via_delegation), 1::bigint, 'delegate sees it');
select public.decide_spend_request(tests.id('r7'), 'approved', 'For Mike');
select tests.eq((select on_behalf_of from public.spend_request_decisions where request_id = tests.id('r7')), tests.id('mike'),
  'decision recorded on behalf of the manager');

select tests.login('olga');
select tests.put('wf_sr', public.upsert_workflow(null, jsonb_build_object('name', 'Big purchases', 'applies_to', 'spend_request',
  'priority', 1, 'min_amount_minor', 200000, 'steps', jsonb_build_array(
    jsonb_build_object('name', 'Manager', 'approver_type', 'manager'),
    jsonb_build_object('name', 'Two directors', 'approver_type', 'role', 'role_code', 'company_admin', 'required_approvals', 1)))));
select tests.put('wf_sr2', public.upsert_workflow(null, jsonb_build_object('name', 'Tries to be default', 'applies_to', 'spend_request',
  'is_default', true, 'priority', 50, 'min_amount_minor', 900000000, 'steps', jsonb_build_array(jsonb_build_object('approver_type', 'manager')))));
select tests.eq((select is_default from public.approval_workflows where id = tests.id('wf_sr2')), false, 'request workflows are never the default');
select tests.eq((select count(*) from public.approval_workflows where organisation_id = tests.id('org_olga') and is_default and applies_to = 'expense'),
  1::bigint, 'the expense default workflow is untouched');
select tests.login('emma');
select tests.put('r8', public.save_spend_request(null, jsonb_build_object('title', 'Server', 'justification',
  'On-site server replacement for the lab.', 'amount_minor', 250000, 'category_id', tests.id('cat_eq'), 'expected_date', current_date + 30)));
select tests.eq((public.submit_spend_request(tests.id('r8')) ->> 'steps')::int, 2, 'request workflow selected by amount');
select tests.eq((select workflow_id from public.spend_request_steps where request_id = tests.id('r8') limit 1), tests.id('wf_sr'), 'from the request workflow');
-- Expenses of the same size keep using expense workflows only.
select tests.put('e8', public.save_expense_draft(null, jsonb_build_object('description', 'Big expense', 'category_id', tests.id('cat_eq'),
  'expense_date', current_date, 'amount_minor', 250000)));
select tests.attach('emma', tests.id('e8'));
select public.submit_expense(tests.id('e8'), true);
select tests.ok(not exists (select 1 from public.approval_steps where expense_id = tests.id('e8') and workflow_id = tests.id('wf_sr')),
  'expense routing ignores spending request workflows');

-- -----------------------------------------------------------------------------
-- Currency and rounding
-- -----------------------------------------------------------------------------
select tests.login('emma');
select tests.put('r9', public.save_spend_request(null, jsonb_build_object('title', 'Hotel in Paris', 'justification',
  'Two nights for the client workshop in Paris.', 'currency', 'EUR', 'amount_minor', 10001, 'category_id', tests.id('cat_sw'),
  'expected_date', current_date + 3)));
select public.submit_spend_request(tests.id('r9'));
-- 100.01 EUR x 0.8571 = 85.718571 GBP -> 85.72 (half away from zero)
select tests.eq((select base_amount_minor from public.spend_requests where id = tests.id('r9')), 8572::bigint, 'EUR converted and rounded');
select tests.put('r10', public.save_spend_request(null, jsonb_build_object('title', 'Tokyo taxi', 'justification',
  'Airport transfer for the Tokyo supplier visit.', 'currency', 'JPY', 'amount_minor', 1000, 'category_id', tests.id('cat_sw'),
  'expected_date', current_date)));
select public.submit_spend_request(tests.id('r10'));
-- 1000 JPY x (0.8571 / 162.4) GBP/JPY x 10^(2-0) = 527.77 -> 528 pence
select tests.eq((select base_amount_minor from public.spend_requests where id = tests.id('r10')), 528::bigint, 'zero-decimal currency via EUR cross rate');
select tests.login('mike');
select public.decide_spend_request(tests.id('r9'), 'approved', null);
select tests.login('emma');
select tests.put('e9', public.create_expense_from_request(tests.id('r9')));
select tests.eq((select currency from public.expenses where id = tests.id('e9')), 'EUR', 'claim pre-filled in the request currency');
-- Claim it in GBP instead (paid on a sterling card): usage is converted back at the request's rate.
select public.save_expense_draft(tests.id('e9'), jsonb_build_object('description', 'Hotel Paris', 'category_id', tests.id('cat_sw'),
  'expense_date', current_date, 'currency', 'GBP', 'amount_minor', 4286, 'merchant_name', 'Hotel du Nord'));
select tests.attach('emma', tests.id('e9'));
select public.submit_expense(tests.id('e9'), true);
-- 42.86 GBP / 0.8571 = 50.0058 EUR -> 50.01 EUR used of 100.01
select tests.eq((select consumed_minor from public.spend_request_register where id = tests.id('r9')), 5001::bigint,
  'cross-currency claim converted at the request rate');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r9')), 'partially_used', 'half used');

-- -----------------------------------------------------------------------------
-- Daily job: reminders and expiry
-- -----------------------------------------------------------------------------
select tests.logout();
update public.spend_requests set valid_until = current_date + 3 where id = tests.id('r6');
update public.spend_requests set valid_until = current_date - 1 where id = tests.id('r7');
select tests.service();
select tests.eq(public.process_spend_requests(), '{"expired": 1, "reminded": 1}'::jsonb, 'one reminder and one expiry');
select tests.eq(public.process_spend_requests(), '{"expired": 0, "reminded": 0}'::jsonb, 'idempotent on re-run');
select tests.logout();
select tests.eq((select status::text from public.spend_requests where id = tests.id('r7')), 'expired', 'expired after its end date');
select tests.eq((select status from public.spend_commitments where request_id = tests.id('r7')), 'released', 'expiry releases the commitment');

-- -----------------------------------------------------------------------------
-- Isolation and visibility
-- -----------------------------------------------------------------------------
select tests.login('zed');
select tests.eq((select count(*) from public.spend_requests), 0::bigint, 'no rows leak to another company');
select tests.eq((select count(*) from public.spend_commitments), 0::bigint, 'no commitments leak');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r8')), 'permission denied|not found',
  'cannot act on another company''s request');
select tests.eq((public.spend_request_overview() ->> 'awaiting_count')::int, 0, 'another company''s overview is its own');
select tests.login('eric');
select tests.throws($$select public.spend_request_overview()$$, 'permission denied', 'overview needs view_all');
select tests.login('fay');
select tests.ok((public.spend_request_overview() ->> 'awaiting_count')::int >= 1, 'Finance overview works');
select tests.login('mike');
select tests.eq((select count(*) from public.spend_requests where id = tests.id('r9')), 1::bigint, 'manager sees a direct report''s request');
select tests.login('olga');
select tests.throws($$update public.organisation_settings set base_currency = 'EUR'$$, 'permission denied', 'settings not writable directly');
select tests.logout();
select tests.throws(format($$update public.organisation_settings set base_currency = 'EUR' where organisation_id = %L$$, tests.id('org_olga')),
  'cannot change after spending requests', 'base currency frozen once requests exist');

-- -----------------------------------------------------------------------------
-- Budget checks on linked expenses count the money once
-- -----------------------------------------------------------------------------
select tests.login('olga');
select tests.put('d_lab', public.upsert_department(null, 'Lab', true));
select tests.login('fay');
select tests.put('b_lab', public.upsert_budget(null, jsonb_build_object('name', 'Lab budget', 'scope_type', 'department',
  'scope_id', tests.id('d_lab'), 'period_start', current_date - 30, 'period_end', current_date + 300, 'amount_minor', 30000,
  'over_budget_action', 'warn')));
select tests.login('emma');
select tests.put('r11', public.save_spend_request(null, jsonb_build_object('title', 'Lab microscope service', 'justification',
  'Annual calibration required before the audit.', 'amount_minor', 30000, 'category_id', tests.id('cat_eq'),
  'department_id', tests.id('d_lab'), 'expected_date', current_date)));
select public.submit_spend_request(tests.id('r11'));
select tests.ok(not (select flags @> '[{"source":"budget"}]' from public.spend_requests where id = tests.id('r11')), 'fits the budget exactly');
select tests.login('mike');
select public.decide_spend_request(tests.id('r11'), 'approved', null);
select tests.login('emma');
select tests.put('r12', public.save_spend_request(null, jsonb_build_object('title', 'Lab gloves', 'justification',
  'Consumables for the calibration visit.', 'amount_minor', 1000, 'category_id', tests.id('cat_eq'),
  'department_id', tests.id('d_lab'), 'expected_date', current_date)));
select public.submit_spend_request(tests.id('r12'));
select tests.ok((select flags @> '[{"source":"budget","code":"over_budget"}]' from public.spend_requests where id = tests.id('r12')),
  'a new request is warned: the budget is fully committed');
select tests.put('e11', public.create_expense_from_request(tests.id('r11')));
select tests.attach('emma', tests.id('e11'));
select public.submit_expense(tests.id('e11'), true);
select tests.ok(not (select flags @> '[{"source":"budget"}]' from public.expenses where id = tests.id('e11')),
  'claiming the approved amount is not flagged as over budget');
select tests.put('e12', public.save_expense_draft(null, jsonb_build_object('description', 'Unplanned lab parts', 'category_id', tests.id('cat_eq'),
  'department_id', tests.id('d_lab'), 'expense_date', current_date, 'amount_minor', 1000)));
select tests.attach('emma', tests.id('e12'));
select public.submit_expense(tests.id('e12'), true);
select tests.ok((select flags @> '[{"source":"budget","code":"over_budget"}]' from public.expenses where id = tests.id('e12')),
  'an unplanned expense is flagged over budget');
select tests.login('fay');
select tests.eq((select remaining_minor from public.budget_status() where budget_id = tests.id('b_lab')), -1000::bigint,
  'available = 300 - (300 claimed + 10 unplanned) - 0 outstanding');

-- -----------------------------------------------------------------------------
-- Review fixes: delegates covering several approvers, module switched off, jobs on read-only workspaces
-- -----------------------------------------------------------------------------
select tests.user('fin2', 'Finn Finance');
select tests.login('olga');
create temp table tk (token text); grant all on tk to authenticated;
insert into tk select public.create_invitation('fin2@example.test', 'Finn Finance', array['finance_admin']) ->> 'token';
select tests.login('fin2');
select public.accept_invitation((select token from tk));
select tests.login('olga');
select tests.put('wf_two', public.upsert_workflow(null, jsonb_build_object('name', 'Two finance approvers', 'applies_to', 'spend_request',
  'priority', 0, 'min_amount_minor', 700000, 'max_amount_minor', 800000, 'steps', jsonb_build_array(
    jsonb_build_object('name', 'Finance x2', 'approver_type', 'role', 'role_code', 'finance_admin', 'required_approvals', 2)))));
-- Mike covers both finance admins while they are away (Fay's delegation is the older one).
select tests.login('fay');
select public.create_delegation(tests.id('mike'), now() - interval '2 minutes', now() + interval '2 days', 'Leave');
select tests.login('fin2');
select public.create_delegation(tests.id('mike'), now() - interval '1 minute', now() + interval '2 days', 'Leave');
select tests.login('emma');
select tests.put('r13', public.save_spend_request(null, jsonb_build_object('title', 'Lab freezer', 'justification',
  'Replacement freezer for temperature-sensitive samples.', 'amount_minor', 750000, 'category_id', tests.id('cat_eq'), 'expected_date', current_date + 20)));
select public.submit_spend_request(tests.id('r13'));
select tests.login('fay');
select public.decide_spend_request(tests.id('r13'), 'approved', null);
select tests.login('mike');
select tests.eq(public.decide_spend_request(tests.id('r13'), 'approved', 'For Finn') ->> 'status', 'approved',
  'a delegate covering two approvers acts for the one who has not decided');
select tests.eq((select on_behalf_of from public.spend_request_decisions where request_id = tests.id('r13') and decided_by = tests.id('mike')),
  tests.id('fin2'), 'recorded on behalf of the second finance admin');

select tests.login('olga');
select public.set_feature_enabled('spend_requests', false);
select tests.login('eric');
select tests.throws($$select public.save_spend_request(null, '{"title":"x"}')$$, 'not enabled', 'no new requests when the module is off');
select tests.login('mike');
select tests.throws(format($$select public.decide_spend_request(%L, 'approved', null)$$, tests.id('r12')), 'not enabled',
  'no decisions (no new commitments) when the module is off');
select tests.login('emma');
select public.end_spend_request(tests.id('r9'), 'Module being retired');
select tests.eq((select status::text from public.spend_requests where id = tests.id('r9')), 'expired', 'approvals can still be ended (money released)');
select tests.login('olga');
select public.set_feature_enabled('spend_requests', true);

select tests.logout();
update public.spend_requests set valid_until = current_date - 1 where id = tests.id('r13');
update public.subscriptions set trial_ends_at = now() - interval '1 day' where organisation_id = tests.id('org_olga');
select tests.service();
select tests.eq((public.process_spend_requests() ->> 'expired')::int, 0, 'jobs skip read-only workspaces');
select tests.logout();
update public.subscriptions set trial_ends_at = now() + interval '10 days' where organisation_id = tests.id('org_olga');
select tests.service();
select tests.eq((public.process_spend_requests() ->> 'expired')::int, 1, 'and resume once access is restored');

\echo 'All spending request assertions passed.'
