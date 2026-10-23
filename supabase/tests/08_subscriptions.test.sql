-- =============================================================================
-- Sanqo Expense — Subscription & Renewal Manager and record attachments: register,
-- billing schedules, frequencies, notice periods, lifecycle, price history, reminders
-- (idempotent), calendar, duplicates, currency conversion, expense/budget integration,
-- permissions and tenant isolation.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('olga', 'Olga Owner');
select tests.user('fay', 'Fay Finance');
select tests.user('aud', 'Audrey Auditor');
select tests.user('mike', 'Mike Manager');
select tests.user('olly', 'Olly Owner');
select tests.user('eric', 'Eric Employee');
select tests.user('zed', 'Zed Elsewhere');
select tests.company('olga', 'Orbit Labs', 'GBP', '[
  {"key":"fay","name":"Fay Finance","roles":["finance_admin"]},
  {"key":"aud","name":"Audrey Auditor","roles":["auditor"]},
  {"key":"mike","name":"Mike Manager","roles":["approver"]},
  {"key":"olly","name":"Olly Owner","roles":["employee"],"manager":"mike"},
  {"key":"eric","name":"Eric Employee","roles":["employee"],"manager":"mike"}]');
select tests.company('zed', 'Zenith Other', 'GBP', '[]');
select tests.logout();
select tests.put('cat_sw', (select id from public.expense_categories where organisation_id = tests.id('org_olga') and name = 'Software & subscriptions'));

-- -----------------------------------------------------------------------------
-- Pure schedule and annualisation maths
-- -----------------------------------------------------------------------------
select tests.eq(app.vs_next_on_or_after('2026-01-31', 'month', 1, '2026-02-15'), '2026-02-28'::date, 'month end: 31 Jan -> 28 Feb');
select tests.eq(app.vs_next_on_or_after('2026-01-31', 'month', 1, '2026-03-01'), '2026-03-31'::date, 'anchor kept: 31 Mar, not 28 Mar');
select tests.eq(app.vs_next_on_or_after('2024-02-29', 'year', 1, '2025-01-01'), '2025-02-28'::date, 'leap day renews on 28 Feb');
select tests.eq(app.vs_next_on_or_after('2026-01-05', 'week', 2, '2026-01-06'), '2026-01-19'::date, 'fortnightly');
select tests.eq(app.vs_next_on_or_after('2026-03-15', 'month', 3, '2026-03-15'), '2026-03-15'::date, 'on the day counts');
select tests.eq(app.vs_annual_minor(1000, 'week', 1), 52179::bigint, 'weekly x 52.18');
select tests.eq(app.vs_annual_minor(4999, 'month', 1), 59988::bigint, 'monthly x 12');
select tests.eq(app.vs_annual_minor(30000, 'month', 3), 120000::bigint, 'quarterly x 4');
select tests.eq(app.vs_annual_minor(50000, 'month', 6), 100000::bigint, 'semi-annual x 2');
select tests.eq(app.vs_annual_minor(120000, 'year', 1), 120000::bigint, 'annual x 1');
select tests.eq(app.vs_annual_minor(1000, 'week', 2), 26089::bigint, 'custom 2-weekly x 26.09');
select tests.eq(app.vs_annual_minor(9900, 'year', 2), 4950::bigint, 'every two years x 0.5');

-- -----------------------------------------------------------------------------
-- Register and permissions
-- -----------------------------------------------------------------------------
select tests.login('fay');
select tests.put('adobe', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Creative Cloud Teams',
  'supplier_name', 'Adobe Systems', 'category_id', tests.id('cat_sw'), 'currency', 'GBP', 'amount_minor', 4999,
  'billing_frequency', 'monthly', 'start_date', current_date - 100, 'next_payment_date', current_date + 2,
  'renewal_date', current_date + 30, 'notice_period_days', 30, 'auto_renew', true, 'owner_user_id', tests.id('olly'),
  'payment_method_note', 'Company Amex ending 1004')));
select tests.eq((select next_payment_date from public.vendor_subscriptions where id = tests.id('adobe')), current_date + 2, 'next payment stored');
select tests.eq((select annual_minor from public.vendor_subscription_register where id = tests.id('adobe')), 59988::bigint, 'annual equivalent');
select tests.eq((select monthly_base_minor from public.vendor_subscription_register where id = tests.id('adobe')), 4999::bigint, 'monthly in base');
select tests.eq((select notice_deadline from public.vendor_subscription_register where id = tests.id('adobe')), current_date, 'notice deadline = renewal - 30 days');
select tests.eq((select risk_code from public.vendor_subscription_register where id = tests.id('adobe')), 'notice_soon', 'risk: notice deadline due');
select tests.throws($$select public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Card test', 'supplier_name', 'X',
  'amount_minor', 100, 'next_payment_date', current_date, 'payment_method_note', 'Visa 4242 4242 4242 4242'))$$,
  'Never enter card numbers', 'card numbers are refused');
select tests.throws($$select public.upsert_vendor_subscription(null, jsonb_build_object('name', 'CVV test', 'supplier_name', 'X',
  'amount_minor', 100, 'next_payment_date', current_date, 'payment_method_note', 'cvv 123'))$$,
  'Never enter card numbers', 'security codes are refused');
select tests.throws($$select public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Too often', 'supplier_name', 'X',
  'amount_minor', 100, 'next_payment_date', current_date, 'billing_frequency', 'custom', 'interval_unit', 'day', 'interval_count', 3))$$,
  'at least 7 days', 'custom intervals have a sensible minimum');

select tests.login('eric');
select tests.eq((select count(*) from public.vendor_subscriptions), 0::bigint, 'employees do not see the register');
select tests.throws($$select public.upsert_vendor_subscription(null, '{"name":"x","supplier_name":"y","amount_minor":1,"next_payment_date":"2026-12-01"}')$$,
  'permission denied', 'employees cannot add subscriptions');
select tests.throws($$select public.vendor_subscription_summary()$$, 'permission denied', 'employees cannot see the dashboard');
select tests.login('olly');
select tests.eq((select count(*) from public.vendor_subscriptions), 1::bigint, 'owners see the subscriptions they own');
select tests.throws(format($$select public.set_vendor_subscription_status(%L, 'paused', '{}')$$, tests.id('adobe')), 'permission denied',
  'owners without manage cannot change it');
select tests.login('aud');
select tests.eq((select count(*) from public.vendor_subscriptions), 1::bigint, 'auditors see the register');
select tests.throws(format($$select public.record_vendor_price_change(%L, 100, 'GBP', current_date, 'x')$$, tests.id('adobe')),
  'permission denied', 'auditors cannot edit');
select tests.login('zed');
select tests.eq((select count(*) from public.vendor_subscriptions), 0::bigint, 'nothing leaks to another company');
select tests.eq((select count(*) from public.vendor_subscription_register), 0::bigint, 'register view isolated');
select tests.throws(format($$select public.record_vendor_price_change(%L, 100, 'GBP', current_date, 'x')$$, tests.id('adobe')),
  'not found', 'another company cannot change it');
select tests.eq((select count(*) from public.vendor_subscription_calendar(current_date, current_date + 90)), 0::bigint, 'calendar isolated');

-- -----------------------------------------------------------------------------
-- Price history
-- -----------------------------------------------------------------------------
select tests.login('fay');
select public.upsert_vendor_subscription(tests.id('adobe'), jsonb_build_object('name', 'Creative Cloud Teams',
  'supplier_name', 'Adobe Systems', 'category_id', tests.id('cat_sw'), 'currency', 'GBP', 'amount_minor', 5499,
  'billing_frequency', 'monthly', 'start_date', current_date - 100, 'next_payment_date', current_date + 2,
  'renewal_date', current_date + 30, 'notice_period_days', 30, 'auto_renew', true, 'owner_user_id', tests.id('olly'),
  'payment_method_note', 'Company Amex ending 1004', 'price_change_reason', 'Seat price rise'));
select tests.eq((select change_minor from public.vendor_subscription_price_changes where subscription_id = tests.id('adobe')), 500::bigint, '+£5.00');
select tests.eq((select change_pct from public.vendor_subscription_price_changes where subscription_id = tests.id('adobe')), 10.00::numeric, '+10.00%');
select tests.eq((select billing_anchor_date from public.vendor_subscriptions where id = tests.id('adobe')), current_date + 2,
  'editing other fields keeps the schedule anchor');
select public.record_vendor_price_change(tests.id('adobe'), 4499, 'GBP', current_date, 'Negotiated discount');
select tests.eq((select change_minor from public.vendor_subscription_price_changes where subscription_id = tests.id('adobe')
  order by created_at desc limit 1), -1000::bigint, 'decreases recorded too');
select tests.throws(format($$select public.record_vendor_price_change(%L, 4499, 'GBP', current_date, 'same')$$, tests.id('adobe')),
  'not changed', 'no empty price changes');
select tests.eq((select last_change_pct from public.vendor_subscription_register where id = tests.id('adobe')), -18.19::numeric,
  'latest change shown on the register');
select tests.throws(format($$delete from public.vendor_subscription_price_changes where subscription_id = %L$$, tests.id('adobe')),
  'permission denied', 'price history cannot be deleted by users');
select tests.logout();
select tests.throws(format($$update public.vendor_subscription_price_changes set change_minor = 0 where subscription_id = %L$$, tests.id('adobe')),
  'append-only', 'price history is append-only');

-- -----------------------------------------------------------------------------
-- Frequencies, calendar and reminders
-- -----------------------------------------------------------------------------
select tests.login('fay');
select tests.put('weekly', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Office plants', 'supplier_name', 'Green Office Ltd',
  'amount_minor', 2500, 'billing_frequency', 'weekly', 'next_payment_date', current_date + 1)));
select tests.put('quarterly', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Insurance', 'supplier_name', 'Hiscox',
  'amount_minor', 30000, 'billing_frequency', 'quarterly', 'start_date', current_date - 80, 'next_payment_date', current_date + 10, 'auto_renew', false,
  'contract_end_date', current_date + 7, 'reminder_days', jsonb_build_array(7))));
select tests.eq((select count(*) from public.vendor_subscription_calendar(current_date, current_date + 27)
  where subscription_id = tests.id('weekly') and kind = 'payment'), 4::bigint, 'weekly: four payments in four weeks');
select tests.eq((select count(*) from public.vendor_subscription_calendar(current_date, current_date + 60)
  where subscription_id = tests.id('quarterly') and kind = 'payment'), 0::bigint, 'no payments after the contract ends');
select tests.ok(exists (select 1 from public.vendor_subscription_calendar(current_date, current_date + 60)
  where subscription_id = tests.id('adobe') and kind = 'notice_deadline' and event_date = current_date), 'notice deadline on the calendar');
select tests.ok(exists (select 1 from public.vendor_subscription_calendar(current_date, current_date + 60)
  where subscription_id = tests.id('adobe') and kind = 'renewal' and event_date = current_date + 30), 'renewal on the calendar');
select tests.throws($$select * from public.vendor_subscription_calendar(current_date, current_date + 500)$$, 'up to 400 days', 'range capped');

select tests.service();
select tests.eq((public.process_vendor_subscriptions() ->> 'reminders')::int, 3,
  'renewal (30-day) + notice deadline (today) for Adobe, contract end (7-day) for insurance');
select tests.eq((select status from public.vendor_subscription_reminders where subscription_id = tests.id('adobe')
  and kind = 'renewal' and offset_days = 60), 'skipped', 'missed 60-day reminder marked skipped, not sent late');
select tests.eq((public.process_vendor_subscriptions() ->> 'reminders')::int, 0, 'running again sends nothing');
select tests.logout();
select tests.eq((select count(*) from public.notifications where type = 'subscription.renewal' and user_id = tests.id('olly')), 1::bigint,
  'owner told once');
select tests.eq((select count(*) from public.notifications where type = 'subscription.notice_deadline'), 3::bigint,
  'notice reminder to the owner, Finance and the Company Admin');
select tests.eq((select count(*) from public.notifications where type like 'subscription.%' and user_id = tests.id('eric')), 0::bigint,
  'nobody else is told');
select tests.eq((select count(*) from public.notifications where type like 'subscription.%' and user_id = tests.id('zed')), 0::bigint,
  'no cross-company reminders');

-- -----------------------------------------------------------------------------
-- Lifecycle (daily job and manual)
-- -----------------------------------------------------------------------------
select tests.login('fay');
select tests.throws(format($$select public.set_vendor_subscription_status(%L, 'cancelled', jsonb_build_object('effective_date', current_date + 10))$$,
  tests.id('weekly')), 'Pending cancellation', 'future cancellation must be pending');
select public.set_vendor_subscription_status(tests.id('weekly'), 'pending_cancellation', jsonb_build_object('effective_date', current_date,
  'reason', 'Moving office', 'supplier_confirmed', false));
select tests.eq((select supplier_cancellation_confirmed from public.vendor_subscriptions where id = tests.id('weekly')), false,
  'not claimed as cancelled with the supplier');
select tests.throws(format($$select public.set_vendor_subscription_status(%L, 'paused', '{}')$$, tests.id('weekly')),
  'cannot be changed', 'invalid transition refused');
select tests.throws(format($$select public.set_vendor_subscription_status(%L, 'expired', '{}')$$, tests.id('weekly')),
  'automatically', 'expiry is never manual');
select tests.logout();
update public.vendor_subscriptions set cancellation_effective_date = current_date - 1 where id = tests.id('weekly');
update public.vendor_subscriptions set contract_end_date = current_date - 1 where id = tests.id('quarterly');
select tests.throws(format($$update public.vendor_subscriptions set status = 'paused' where id = %L$$, tests.id('weekly')),
  'Invalid subscription status change', 'state machine enforced in the database');
select tests.login('fay');
select tests.put('annual', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Accounting software', 'supplier_name', 'Xero',
  'amount_minor', 120000, 'billing_frequency', 'annual', 'next_payment_date', current_date + 200, 'renewal_date', current_date + 200,
  'renewal_term_months', 12, 'auto_renew', true)));
select tests.logout();
update public.vendor_subscriptions set renewal_date = current_date - 3, next_payment_date = current_date - 3,
  billing_anchor_date = current_date - 3 where id = tests.id('annual');
select tests.service();
select tests.eq((public.process_vendor_subscriptions() - 'reminders' - 'schedules_advanced'), '{"ended": 2, "renewed": 1}'::jsonb,
  'one cancellation took effect, one contract ended, one auto-renewed');
select tests.logout();
select tests.eq((select status::text from public.vendor_subscriptions where id = tests.id('weekly')), 'cancelled', 'cancellation took effect');
select tests.eq((select status::text from public.vendor_subscriptions where id = tests.id('quarterly')), 'expired', 'fixed contract expired');
select tests.eq((select renewal_date from public.vendor_subscriptions where id = tests.id('annual')), (current_date - 3 + interval '12 months')::date,
  'auto-renewal rolled forward by the term');
select tests.eq((select next_payment_date from public.vendor_subscriptions where id = tests.id('annual')), (current_date - 3 + interval '1 year')::date,
  'expected payment date advanced');
select tests.eq((select count(*) from public.expenses where vendor_subscription_id = tests.id('annual')), 0::bigint,
  'no payment is invented when a date passes');
select tests.login('fay');
select public.set_vendor_subscription_status(tests.id('weekly'), 'active', '{"reason": "Re-subscribed"}');
select tests.eq((select status::text from public.vendor_subscriptions where id = tests.id('weekly')), 'active', 'reactivated');
select tests.ok((select count(*) >= 3 from public.vendor_subscription_events where subscription_id = tests.id('weekly')), 'history kept');

-- -----------------------------------------------------------------------------
-- Duplicates
-- -----------------------------------------------------------------------------
select tests.put('zoom1', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Zoom Pro (Sales)', 'supplier_name', 'Zoom Video',
  'category_id', tests.id('cat_sw'), 'amount_minor', 1399, 'billing_frequency', 'monthly', 'next_payment_date', current_date + 5)));
select tests.put('zoom2', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Zoom Pro (Marketing)', 'supplier_name', 'ZOOM VIDEO',
  'category_id', tests.id('cat_sw'), 'amount_minor', 1399, 'billing_frequency', 'monthly', 'next_payment_date', current_date + 12)));
select tests.ok(exists (select 1 from public.vendor_subscription_duplicates()
  where least(subscription_a, subscription_b) = least(tests.id('zoom1'), tests.id('zoom2'))
    and 'Same supplier' = any (reasons) and 'Similar recurring cost' = any (reasons)), 'likely duplicate flagged');
select tests.ok(not exists (select 1 from public.vendor_subscription_duplicates()
  where tests.id('annual') in (subscription_a, subscription_b)), 'unrelated subscriptions are not flagged');
select public.review_subscription_duplicate(tests.id('zoom2'), tests.id('zoom1'), 'Separate teams, separate licences');
select tests.ok(not exists (select 1 from public.vendor_subscription_duplicates()
  where tests.id('zoom1') in (subscription_a, subscription_b)), 'dismissed pairs are hidden');
select tests.eq((select status::text from public.vendor_subscriptions where id = tests.id('zoom2')), 'active', 'nothing is cancelled automatically');

-- -----------------------------------------------------------------------------
-- Currency: never add currencies without a rate
-- -----------------------------------------------------------------------------
select tests.put('usd', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'GitHub Team', 'supplier_name', 'GitHub',
  'currency', 'USD', 'amount_minor', 4000, 'billing_frequency', 'monthly', 'next_payment_date', current_date + 3)));
select tests.ok((select annual_base_minor is null from public.vendor_subscription_register where id = tests.id('usd')), 'no USD rate: not converted');
select tests.ok((public.vendor_subscription_summary() -> 'unconverted') @> '[{"currency":"USD","annual_minor":48000}]', 'listed as unconverted');
create temp table snap (v bigint); grant all on snap to authenticated;
insert into snap select (public.vendor_subscription_summary() ->> 'annual_base_minor')::bigint;
select tests.service();
select public.import_reference_rates('EUR', current_date - 1, 'ECB', '{"GBP": 0.85, "USD": 1.10}');
select tests.login('fay');
-- 48,000 US cents/yr x (0.85 / 1.10) = 37,090.909 -> 37,091 pence
select tests.eq((select annual_base_minor from public.vendor_subscription_register where id = tests.id('usd')), 37091::bigint, 'converted via EUR cross rate');
select tests.eq((public.vendor_subscription_summary() ->> 'annual_base_minor')::bigint - (select v from snap), 37091::bigint,
  'added to the total only once converted');

-- -----------------------------------------------------------------------------
-- Actual payments (linked expenses), forecasts and budgets
-- -----------------------------------------------------------------------------
select tests.put('b_sw', public.upsert_budget(null, jsonb_build_object('name', 'Software', 'scope_type', 'category',
  'scope_id', tests.id('cat_sw'), 'period_start', current_date - 30, 'period_end', current_date + 300, 'amount_minor', 200000)));
select tests.put('slack', public.upsert_vendor_subscription(null, jsonb_build_object('name', 'Slack Pro', 'supplier_name', 'Slack',
  'category_id', tests.id('cat_sw'), 'amount_minor', 1000, 'billing_frequency', 'monthly', 'next_payment_date', current_date + 2,
  'budget_id', tests.id('b_sw'))));
select tests.ok((select forecast_minor from public.subscription_budget_forecast() where budget_id = tests.id('b_sw')) between 9000 and 10000,
  'budget forecast counts the expected payments (9–10 months)');
create temp table f0 (v bigint); grant all on f0 to authenticated;
insert into f0 select forecast_minor from public.subscription_budget_forecast() where budget_id = tests.id('b_sw');
select tests.login('eric');
select tests.put('e_slack', public.save_expense_draft(null, jsonb_build_object('description', 'Slack October', 'category_id', tests.id('cat_sw'),
  'expense_date', current_date, 'amount_minor', 1000, 'merchant_name', 'Slack')));
select tests.attach('eric', tests.id('e_slack'));
select public.submit_expense(tests.id('e_slack'), true);
select tests.login('fay');
select tests.throws(format($$select public.link_expense_to_subscription(%L, %L)$$, tests.id('e_slack'), tests.id('slack')),
  'Only approved', 'only approved expenses are recorded as payments');
select tests.login('mike');
select public.decide_expense(tests.id('e_slack'), 'approved', null);
select tests.login('fay');
select public.link_expense_to_subscription(tests.id('e_slack'), tests.id('slack'));
select tests.eq((select count(*) from public.vendor_subscription_payments(tests.id('slack'))), 1::bigint, 'payment listed on the subscription');
select tests.eq((select forecast_minor from public.subscription_budget_forecast() where budget_id = tests.id('b_sw')), (select v from f0) - 1000,
  'the recorded payment is not forecast again (no double counting)');
select tests.ok((public.vendor_subscription_summary() ->> 'actual_12m_base_minor')::bigint = 1000, 'actual payments reported separately');
select tests.login('olly');
select tests.throws(format($$select * from public.vendor_subscription_payments(%L)$$, tests.id('slack')), 'not found', 'only viewers see payments');
select tests.login('zed');
select tests.throws(format($$select public.link_expense_to_subscription(%L, %L)$$, tests.id('e_slack'), tests.id('slack')),
  'not found', 'cross-company linking refused');

-- Supplier analysis
select tests.login('fay');
select tests.eq((select subscriptions from public.vendor_supplier_analysis() where supplier ilike 'zoom%'), 2, 'suppliers grouped case-insensitively');
select tests.eq((select actual_12m_base_minor from public.vendor_supplier_analysis() where supplier = 'Slack'), 1000::bigint, 'actual spend by supplier');

-- -----------------------------------------------------------------------------
-- Reminder settings
-- -----------------------------------------------------------------------------
select public.update_subscription_reminder_defaults(array[45, 10, 0]::smallint[]);
select tests.eq((select subscription_reminder_days from public.organisation_settings where organisation_id = tests.id('org_olga')),
  array[45, 10, 0]::smallint[], 'company reminder days saved');
select tests.throws($$select public.update_subscription_reminder_defaults(array[400]::smallint[])$$, '0 to 365', 'validated');
select tests.login('eric');
select tests.throws($$select public.update_subscription_reminder_defaults(array[5]::smallint[])$$, 'permission denied', 'employees cannot change reminders');

-- -----------------------------------------------------------------------------
-- Attachments (contracts and quotes)
-- -----------------------------------------------------------------------------
select tests.login('fay');
select tests.ok((public.assert_can_attach('vendor_subscription', tests.id('adobe')) ->> 'prefix') like '%/vs/' || tests.id('adobe') || '/',
  'managers may attach contracts');
select tests.login('eric');
select tests.throws(format($$select public.assert_can_attach('vendor_subscription', %L)$$, tests.id('adobe')), 'Permission denied|not found',
  'employees cannot attach to subscriptions');
select tests.login('zed');
select tests.throws(format($$select public.assert_can_attach('vendor_subscription', %L)$$, tests.id('adobe')), 'not found', 'nor other companies');
select tests.service();
select tests.throws(format($$select public.register_attachment(%L, 'aal2', %L, 'vendor_subscription', %L, %L, 'c.pdf', 'application/pdf', 1000, %L, 1, 'contract')$$,
  tests.id('fay'), tests.id('org_olga'), tests.id('adobe'), tests.id('org_olga') || '/vs/' || tests.id('quarterly') || '/x.pdf', repeat('c', 64)),
  'Invalid storage path', 'paths must belong to the record');
select tests.throws(format($$select public.register_attachment(%L, 'aal2', %L, 'vendor_subscription', %L, %L, 'c.pdf', 'application/pdf', 1000, %L, 1, 'contract')$$,
  tests.id('eric'), tests.id('org_olga'), tests.id('adobe'), tests.id('org_olga') || '/vs/' || tests.id('adobe') || '/x.pdf', repeat('c', 64)),
  'Permission denied', 'actor re-checked by the service function');
select tests.throws(format($$select public.register_attachment(%L, 'aal1', %L, 'vendor_subscription', %L, %L, 'c.pdf', 'application/pdf', 1000, %L, 1, 'contract')$$,
  tests.id('fay'), tests.id('org_olga'), tests.id('adobe'), tests.id('org_olga') || '/vs/' || tests.id('adobe') || '/x.pdf', repeat('c', 64)),
  'Permission denied', 'privileged attach needs two-step verification');
select tests.put('att', public.register_attachment(tests.id('fay'), 'aal2', tests.id('org_olga'), 'vendor_subscription', tests.id('adobe'),
  tests.id('org_olga') || '/vs/' || tests.id('adobe') || '/' || gen_random_uuid() || '.pdf', 'contract.pdf', 'application/pdf', 1000,
  repeat('c', 64), 1, 'contract'));
select tests.login('olly');
select tests.eq((select count(*) from public.record_attachments where id = tests.id('att')), 1::bigint, 'the owner can read the contract');
select tests.login('eric');
select tests.eq((select count(*) from public.record_attachments where id = tests.id('att')), 0::bigint, 'others cannot');
select tests.login('fay');
select tests.ok(public.remove_attachment(tests.id('att')) like '%/vs/' || tests.id('adobe') || '/%', 'remove returns the storage path');
select tests.eq((select count(*) from public.record_attachments where id = tests.id('att')), 0::bigint, 'removed');

-- Quotes on a spending request: only while the request is being edited, only by the requester.
select tests.login('eric');
select tests.put('sr', public.save_spend_request(null, jsonb_build_object('title', 'New laptop', 'justification',
  'Current laptop is four years old and failing.', 'amount_minor', 90000, 'category_id', tests.id('cat_sw'), 'expected_date', current_date + 3)));
select tests.ok((public.assert_can_attach('spend_request', tests.id('sr')) ->> 'prefix') like '%/sr/%', 'requester can attach a quote');
select tests.login('olly');
select tests.throws(format($$select public.assert_can_attach('spend_request', %L)$$, tests.id('sr')), 'not found', 'colleagues cannot');
select tests.login('eric');
select public.submit_spend_request(tests.id('sr'));
select tests.throws(format($$select public.assert_can_attach('spend_request', %L)$$, tests.id('sr')), 'being edited', 'locked after submission');

-- -----------------------------------------------------------------------------
-- Review fixes: owners only see payments they could open; quotes kept after submission
-- -----------------------------------------------------------------------------
select tests.login('fay');
select public.upsert_vendor_subscription(tests.id('slack'), jsonb_build_object('name', 'Slack Pro', 'supplier_name', 'Slack',
  'category_id', tests.id('cat_sw'), 'amount_minor', 1000, 'billing_frequency', 'monthly', 'next_payment_date', current_date + 2,
  'budget_id', tests.id('b_sw'), 'owner_user_id', tests.id('olly')));
select tests.login('olly');
select tests.eq((select count(*) from public.vendor_subscription_payments(tests.id('slack'))), 0::bigint,
  'an owner without subscription access does not see a colleague''s expense');
select tests.ok(not exists (select 1 from public.vendor_subscription_events where subscription_id = tests.id('slack')
  and event = 'payment_linked' and detail ? 'amount_minor'), 'history does not expose expense amounts');
select tests.login('fay');
select tests.eq((select count(*) from public.vendor_subscription_payments(tests.id('slack'))), 1::bigint, 'Finance still sees it');

\echo 'All subscription assertions passed.'
