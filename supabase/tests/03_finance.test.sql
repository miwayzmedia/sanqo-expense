-- =============================================================================
-- Sanqo Expense — multi-currency, mileage, reimbursements, budgets, reports, retention.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('owen', 'Owen Owner');
select tests.user('fran', 'Fran Finance');
select tests.user('max', 'Max Manager');
select tests.user('ella', 'Ella Employee');
select tests.user('ted', 'Ted Employee');
select tests.company('owen', 'Fjord Freight', 'GBP', '[
  {"key":"fran","name":"Fran Finance","roles":["finance_admin"]},
  {"key":"max","name":"Max Manager","roles":["approver"]},
  {"key":"ella","name":"Ella Employee","roles":["employee"],"manager":"max"},
  {"key":"ted","name":"Ted Employee","roles":["employee"],"manager":"max"}]');
select tests.logout();
select tests.put('cat_travel', (select id from public.expense_categories where organisation_id = tests.id('org_owen') and name = 'Travel'));
select tests.put('cat_meals', (select id from public.expense_categories where organisation_id = tests.id('org_owen') and name = 'Meals & subsistence'));

-- Platform reference rates (ECB style: 1 EUR = x)
select tests.service();
select tests.eq(public.import_reference_rates('EUR', current_date - 3, 'ECB', '{"GBP": 0.85, "USD": 1.10, "JPY": 160.5, "KWD": 0.33, "XXX": 5}'),
  4, 'reference rates imported (unknown currencies skipped)');
select tests.logout();

-- -----------------------------------------------------------------------------
-- Currency conversion with provenance
-- -----------------------------------------------------------------------------
select tests.login('ella');
-- EUR→GBP: inverse of EUR/GBP? No — direct EUR→GBP reference rate 0.85.
select tests.put('fx_eur', public.save_expense_draft(null, jsonb_build_object('description', 'Taxi in Paris', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date - 1, 'currency', 'EUR', 'amount_minor', 2350)));
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_eur')), 1998::bigint,
  'EUR 23.50 × 0.85 = GBP 19.975 → 19.98 (half away from zero)');
select tests.eq((select fx_source from public.expenses where id = tests.id('fx_eur')), 'reference:ECB', 'rate source recorded');
select tests.eq((select fx_rate_date from public.expenses where id = tests.id('fx_eur')), current_date - 3, 'rate date recorded');
select tests.ok((select fx_rate_id is not null from public.expenses where id = tests.id('fx_eur')), 'rate row linked');

-- USD→GBP: cross via EUR = 0.85 / 1.10
select tests.put('fx_usd', public.save_expense_draft(null, jsonb_build_object('description', 'Hotel NYC', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date - 1, 'currency', 'USD', 'amount_minor', 100000)));
select tests.eq((select fx_rate from public.expenses where id = tests.id('fx_usd')), 0.772727272727::numeric(24,12), 'cross rate via EUR');
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_usd')), 77273::bigint, 'USD 1000 → GBP 772.73');
select tests.ok((select fx_source like '%cross via EUR%' from public.expenses where id = tests.id('fx_usd')), 'cross provenance recorded');

-- JPY has no minor units; KWD has three.
select tests.put('fx_jpy', public.save_expense_draft(null, jsonb_build_object('description', 'Tokyo lunch', 'category_id',
  tests.id('cat_meals'), 'expense_date', current_date - 1, 'currency', 'JPY', 'amount_minor', 3210)));
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_jpy')), 1700::bigint,
  'JPY 3,210 × (0.85/160.5) = GBP 17.00 (minor units respected)');
select tests.put('fx_kwd', public.save_expense_draft(null, jsonb_build_object('description', 'Kuwait taxi', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date - 1, 'currency', 'KWD', 'amount_minor', 5250)));
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_kwd')), 1352::bigint,
  'KWD 5.250 × (0.85/0.33) = GBP 13.52');

-- Company rate beats reference rate on the same date; employee rates need permission.
select tests.login('fran');
select public.add_exchange_rate('EUR', 'GBP', 0.9, current_date - 3);
select tests.login('ella');
select public.save_expense_draft(tests.id('fx_eur'), jsonb_build_object('description', 'Taxi in Paris', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date - 1, 'currency', 'EUR', 'amount_minor', 2350));
select tests.eq((select fx_source from public.expenses where id = tests.id('fx_eur')), 'company:manual', 'company rate preferred');
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_eur')), 2115::bigint, 'EUR 23.50 × 0.9 = 21.15');
select tests.throws(format($$select public.save_expense_draft(%L, jsonb_build_object('description', 'x', 'currency', 'EUR',
  'amount_minor', 100, 'employee_fx_rate', 0.5))$$, tests.id('fx_eur')), 'does not allow employees', 'employee rates off by default');
select tests.put('fx_old', public.save_expense_draft(null, jsonb_build_object('description', 'Old Swiss trip', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date - 10, 'currency', 'CHF', 'amount_minor', 1000)));
select tests.attach('ella', tests.id('fx_old'));
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('fx_old')), 'No exchange rate', 'missing rate blocks submission');

-- Base amount is frozen at submission
select tests.attach('ella', tests.id('fx_eur'));
select public.submit_expense(tests.id('fx_eur'), true);
select tests.login('fran');
select public.add_exchange_rate('EUR', 'GBP', 0.5, current_date - 2);
select tests.eq((select base_amount_minor from public.expenses where id = tests.id('fx_eur')), 2115::bigint,
  'new rates never change submitted base amounts');

-- Multi-currency module off: base currency only for new expenses
select tests.login('owen');
select public.set_feature_enabled('multi_currency', false);
select tests.login('ted');
select tests.throws(format($$select public.save_expense_draft(null, jsonb_build_object('description', 'x', 'currency', 'EUR', 'amount_minor', 100))$$),
  'multi_currency feature is not enabled', 'foreign currency refused when module disabled');
select tests.login('owen');
select public.set_feature_enabled('multi_currency', true);

-- -----------------------------------------------------------------------------
-- Mileage with year-to-date tiers (HMRC defaults: 45p to 10,000 miles, then 25p)
-- -----------------------------------------------------------------------------
select tests.logout();
select tests.put('rate_car', (select id from public.mileage_rates where organisation_id = tests.id('org_owen') and vehicle_type = 'car'));
select tests.login('ted');
select tests.put('m1', public.save_expense_draft(null, jsonb_build_object('expense_type', 'mileage', 'description', 'Depot visits',
  'expense_date', current_date - 1, 'mileage', jsonb_build_object('from_place', 'Leeds', 'to_place', 'York', 'distance', 9990,
  'rate_id', tests.id('rate_car')))));
select tests.eq((select amount_minor from public.expenses where id = tests.id('m1')), 449550::bigint, '9,990 mi × 45p = £4,495.50');
select tests.eq((select name from public.expense_categories c join public.expenses e on e.category_id = c.id where e.id = tests.id('m1')),
  'Mileage', 'mileage category defaulted');
select public.submit_expense(tests.id('m1'), true);
select tests.eq((select status::text from public.expenses where id = tests.id('m1')), 'submitted', 'mileage claims need no receipt');
select tests.put('m2', public.save_expense_draft(null, jsonb_build_object('expense_type', 'mileage', 'description', 'Client visit',
  'expense_date', current_date - 1, 'mileage', jsonb_build_object('from_place', 'York', 'to_place', 'Hull', 'distance', 20,
  'is_round_trip', true, 'rate_id', tests.id('rate_car')))));
select tests.eq((select distance from public.mileage_details where expense_id = tests.id('m2')), 40.00::numeric, 'round trip doubled');
select tests.eq((select amount_minor from public.expenses where id = tests.id('m2')), 1200::bigint,
  'threshold crossed: 10 mi × 45p + 30 mi × 25p = £12.00');
select tests.ok((select calculation -> 'tiers' -> 1 ->> 'units' = '30.00' from public.mileage_details where expense_id = tests.id('m2')),
  'calculation evidence stored');
select tests.throws($$select public.save_expense_draft(null, '{"expense_type":"mileage","description":"x","expense_date":"2000-01-01","mileage":{"from_place":"a","to_place":"b","distance":-5}}')$$,
  'distance', 'negative distance rejected');
select tests.login('fran');
select public.upsert_mileage_rate(tests.id('rate_car'), '{"valid_to":"2099-12-31","is_active":true,"notes":"Reviewed"}');
select tests.eq((select rate_minor from public.mileage_rates where id = tests.id('rate_car')), 45.0000::numeric,
  'rates used by submitted claims cannot be repriced');

-- -----------------------------------------------------------------------------
-- Budgets: warn, block, extra approval, threshold alerts
-- -----------------------------------------------------------------------------
select tests.login('owen');
select tests.put('cc_ops', public.upsert_cost_centre(null, 'OPS', 'Operations', tests.id('max'), true));
select public.update_member(tests.id('ella'), jsonb_build_object('cost_centre_id', tests.id('cc_ops')));
select tests.put('b_ops', public.upsert_budget(null, jsonb_build_object('name', 'Ops monthly', 'scope_type', 'cost_centre',
  'scope_id', tests.id('cc_ops'), 'period_start', current_date - 20, 'period_end', current_date + 10, 'amount_minor', 10000,
  'alert_threshold_pct', 50, 'over_budget_action', 'extra_approval', 'owner_user_id', tests.id('max'))));
select tests.login('ella');
select tests.put('bx1', public.save_expense_draft(null, jsonb_build_object('description', 'Pallet wrap', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date, 'amount_minor', 6000)));
select tests.eq((select cost_centre_id from public.expenses where id = tests.id('bx1')), tests.id('cc_ops'),
  'cost centre defaulted from the member');
select tests.attach('ella', tests.id('bx1'));
select public.submit_expense(tests.id('bx1'), true);
select tests.login('max');
select tests.ok(exists (select 1 from public.notifications where type = 'budget.threshold' and title like 'Budget 50%'),
  'owner alerted at the threshold');
select tests.login('ella');
select tests.put('bx2', public.save_expense_draft(null, jsonb_build_object('description', 'Forklift hire', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date, 'amount_minor', 5000)));
select tests.attach('ella', tests.id('bx2'));
select tests.eq((public.submit_expense(tests.id('bx2'), true) ->> 'steps')::int, 2, 'over budget adds a Finance approval step');
select tests.ok((select flags @> '[{"code":"over_budget"}]' from public.expenses where id = tests.id('bx2')), 'over-budget flag recorded');
select tests.login('max');
select tests.eq((select count(*) from public.notifications where type = 'budget.threshold'), 2::bigint,
  'alerts fire once per threshold (50% and 100%)');
select tests.eq((select committed_minor from public.budget_status() where budget_id = tests.id('b_ops')), 11000::bigint,
  'budget view: committed = submitted + approved');
select tests.login('owen');
select public.upsert_budget(tests.id('b_ops'), jsonb_build_object('name', 'Ops monthly', 'scope_type', 'cost_centre',
  'scope_id', tests.id('cc_ops'), 'period_start', current_date - 20, 'period_end', current_date + 10, 'amount_minor', 10000,
  'alert_threshold_pct', 50, 'over_budget_action', 'block'));
select tests.login('ella');
select tests.put('bx3', public.save_expense_draft(null, jsonb_build_object('description', 'More wrap', 'category_id',
  tests.id('cat_travel'), 'expense_date', current_date, 'amount_minor', 100)));
select tests.attach('ella', tests.id('bx3'));
select tests.throws(format($$select public.submit_expense(%L, true)$$, tests.id('bx3')), 'Exceeds the "Ops monthly" budget',
  'blocking budget enforced');
select tests.login('ted');
select tests.eq((select count(*) from public.budget_status()), 0::bigint, 'employees cannot see budgets');

-- -----------------------------------------------------------------------------
-- Reimbursements: queue → batch → paid; cancel; reopen guard
-- -----------------------------------------------------------------------------
select tests.login('max');
select public.decide_expense(tests.id('m1'), 'approved', null);
select public.decide_expense(tests.id('bx1'), 'approved', null);
select public.decide_expense(tests.id('fx_eur'), 'approved', null);
select tests.login('fran');
select tests.eq((select count(*) from public.expenses where status = 'approved' and reimbursement_status = 'unpaid'), 3::bigint,
  'three expenses awaiting reimbursement');
select tests.throws(format($$select public.create_reimbursement_batch(array[%L]::uuid[], null)$$, tests.id('m2')),
  'not awaiting reimbursement', 'only approved, unpaid expenses can be batched');
select tests.put('batch1', public.create_reimbursement_batch(array[tests.id('m1'), tests.id('fx_eur')], 'Weekly run'));
select tests.eq((select total_minor from public.reimbursement_batches where id = tests.id('batch1')), (449550 + 2115)::bigint,
  'batch total in base currency');
select tests.eq((select reference from public.reimbursement_batches where id = tests.id('batch1')), 'PAY-00001', 'batch reference');
select tests.throws(format($$select public.create_reimbursement_batch(array[%L]::uuid[], null)$$, tests.id('m1')),
  'not awaiting reimbursement', 'an expense cannot be in two batches');
select tests.throws(format($$select public.reopen_expense(%L, 'Wrong')$$, tests.id('m1')), 'not in a payment batch',
  'scheduled expenses cannot be reopened');
select tests.throws(format($$select public.mark_batch_paid(%L, current_date + 1, 'BACS', 'REF1')$$, tests.id('batch1')),
  'not in the future', 'payment date cannot be in the future');
select tests.throws(format($$select public.mark_batch_paid(%L, current_date, 'BACS', '')$$, tests.id('batch1')),
  'payment reference', 'payment reference required');
select public.mark_batch_paid(tests.id('batch1'), current_date, 'BACS', 'BACS-2210');
select tests.eq((select reimbursement_status::text from public.expenses where id = tests.id('m1')), 'paid', 'expense recorded as paid');
select tests.throws(format($$select public.cancel_batch(%L, 'Oops')$$, tests.id('batch1')), 'This batch is paid',
  'paid batches cannot be cancelled');
select tests.put('batch2', public.create_reimbursement_batch(array[tests.id('bx1')], null));
select public.cancel_batch(tests.id('batch2'), 'Bank details wrong');
select tests.eq((select reimbursement_status::text from public.expenses where id = tests.id('bx1')), 'unpaid',
  'cancelling returns expenses to the queue');
select tests.login('ted');
select tests.ok(exists (select 1 from public.notifications where type = 'expense.reimbursed'), 'employee told about the payment');
select tests.eq((select count(*) from public.reimbursement_batches), 0::bigint, 'employees cannot see batches');
select tests.eq((select count(*) from public.reimbursement_items), 1::bigint, 'employees see their own batch lines only');
select tests.login('max');
select tests.throws($$select public.create_reimbursement_batch(array[gen_random_uuid()], null)$$, 'Permission denied',
  'approvers cannot pay');
select public.decide_expense(tests.id('bx2'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('bx2')), 'submitted', 'manager approval alone is not enough');
select tests.login('fran');
select public.decide_expense(tests.id('bx2'), 'approved', null);
select tests.eq((select status::text from public.expenses where id = tests.id('bx2')), 'approved', 'finance step completes the over-budget expense');

-- -----------------------------------------------------------------------------
-- Reports
-- -----------------------------------------------------------------------------
select tests.login('fran');
select tests.eq((public.dashboard_summary('{}') -> 'totals' ->> 'reimbursed_minor')::bigint, (449550 + 2115)::bigint,
  'dashboard: reimbursed total');
select tests.ok((public.dashboard_summary('{}') -> 'totals' ->> 'approved_count')::int >= 3, 'dashboard: approved count');
select tests.login('ted');
select tests.eq((public.dashboard_summary('{}') -> 'totals' ->> 'count')::int, 1, 'employees only count their own submitted expenses (drafts excluded)');
select tests.login('max');
select tests.ok((public.dashboard_summary('{"scope":"team"}') -> 'totals' ->> 'count')::int >= 4, 'manager sees team totals');

\echo 'All finance assertions passed.'
