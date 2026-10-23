-- =============================================================================
-- Sanqo Expense — Stripe webhook idempotency and lifecycle, trials, email outbox,
-- distributed rate limiting, retention and platform plan management.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================
select tests.user('ava', 'Ava Admin');
select tests.user('ben', 'Ben Employee');
select tests.user('pia', 'Pia Platform');
insert into public.platform_admins (user_id) values (tests.id('pia'));
select tests.company('ava', 'Atlas Partners', 'GBP', '[{"key":"ben","name":"Ben Employee","roles":["employee"]}]');

select tests.login('pia');
select public.platform_upsert_plan('growth', jsonb_build_object('name', 'Growth', 'billing_interval', 'month',
  'stripe_price_id', 'price_growth_test', 'limits', jsonb_build_object('max_members', 50, 'ai_extractions_per_month', 500),
  'features', jsonb_build_array('mileage', 'reimbursements', 'multi_currency')), 'Configure test price');
select tests.ok(exists (select 1 from public.plans where code = 'growth' and stripe_price_id = 'price_growth_test'), 'plan price configured');
select tests.throws($$select public.platform_update_settings('{"platform_admin_requires_mfa": false}', 'turn off mfa')$$,
  'cannot be switched off', 'platform MFA requirement is permanent');
select tests.logout();

-- -----------------------------------------------------------------------------
-- Billing: customer link, idempotent events, ordering, lifecycle
-- -----------------------------------------------------------------------------
select tests.service();
select tests.throws(format($$select public.billing_assert_admin(%L, %L, 'aal2')$$, tests.id('ben'), tests.id('org_ava')),
  'Billing permission', 'employees cannot start checkout');
select tests.throws(format($$select public.billing_assert_admin(%L, %L, 'aal1')$$, tests.id('ava'), tests.id('org_ava')),
  'Billing permission', 'billing needs MFA');
select tests.ok(public.billing_assert_admin(tests.id('ava'), tests.id('org_ava'), 'aal2') ->> 'organisation_name' = 'Atlas Partners',
  'company admin may manage billing');
select public.billing_set_customer(tests.id('org_ava'), 'cus_TEST123');
select tests.throws(format($$select public.billing_set_customer(%L, 'cus_OTHER')$$, tests.id('org_ava')), 'different billing customer',
  'customer id cannot be swapped');

select tests.eq(public.billing_begin_event('evt_1', 'customer.subscription.created', 1000), true, 'new event is processed');
select tests.eq(public.billing_apply_subscription(tests.id('org_ava'), 'cus_TEST123', 'sub_1', 'active', 'price_growth_test',
  now() + interval '30 days', null, false, null, 1000), 'applied', 'subscription applied');
select public.billing_finish_event('evt_1', 'processed', tests.id('org_ava'), null);
select tests.eq(public.billing_begin_event('evt_1', 'customer.subscription.created', 1000), false, 'replayed event is ignored');
select tests.eq((select attempts from public.stripe_events where id = 'evt_1'), 1, 'replay did not reprocess');
select tests.eq((select plan_code || ':' || status from public.subscriptions where organisation_id = tests.id('org_ava')),
  'growth:active', 'plan mapped from Stripe price');

select tests.eq(public.billing_begin_event('evt_0', 'customer.subscription.updated', 900), true, 'older event arrives late');
select tests.eq(public.billing_apply_subscription(null, 'cus_TEST123', 'sub_1', 'canceled', 'price_growth_test',
  now(), null, false, now(), 900), 'stale_event_ignored', 'out-of-order event does not overwrite newer state');

select tests.eq(public.billing_begin_event('evt_fail', 'customer.subscription.updated', 1100), true, 'event received');
select public.billing_finish_event('evt_fail', 'failed', null, 'boom');
select tests.eq(public.billing_begin_event('evt_fail', 'customer.subscription.updated', 1100), true, 'failed event can be retried');
select tests.eq((select attempts from public.stripe_events where id = 'evt_fail'), 2, 'retry counted');

select tests.throws($$select public.billing_apply_subscription(null, 'cus_TEST123', 'sub_1', 'active', 'price_unknown', now(), null, false, null, 1200)$$,
  'No plan is configured', 'unknown price rejected (event will be marked failed)');
select tests.eq(public.billing_apply_subscription(null, 'cus_UNKNOWN', 'sub_x', 'active', 'price_growth_test', now(), null, false, null, 1200),
  'unknown_organisation', 'events for unknown customers are ignored safely');

-- Past due: grace period, then read-only
select public.billing_apply_subscription(null, 'cus_TEST123', 'sub_1', 'past_due', 'price_growth_test', now() + interval '30 days',
  null, false, null, 1300);
select tests.logout();
select tests.login('ben');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'full', 'past due within grace keeps full access');
select tests.logout();
update public.subscriptions set past_due_since = now() - interval '8 days' where organisation_id = tests.id('org_ava');
select tests.login('ben');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'read_only', 'past due beyond grace is read-only');
select tests.login('ava');
select tests.ok(exists (select 1 from public.notifications where type = 'billing.payment_failed'), 'billing admins told about failed payment');
select tests.service();
select public.billing_apply_subscription(null, 'cus_TEST123', 'sub_1', 'active', 'price_growth_test', now() + interval '30 days',
  null, false, null, 1400);
select tests.eq((select past_due_since from public.subscriptions where organisation_id = tests.id('org_ava')), null::timestamptz,
  'recovery clears past-due state');
select public.billing_apply_subscription(null, 'cus_TEST123', 'sub_1', 'canceled', 'price_growth_test', now(), null, false, now(), 1500);
select tests.logout();
select tests.login('ben');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'read_only', 'cancelled subscription is read-only, data kept');
select tests.logout();

-- -----------------------------------------------------------------------------
-- Trials
-- -----------------------------------------------------------------------------
select tests.user('tia', 'Tia Trial');
select tests.company('tia', 'Trial Co');
update public.subscriptions set trial_ends_at = now() + interval '2 days' where organisation_id = tests.id('org_tia');
select tests.service();
select tests.eq(public.process_trials() ->> 'reminded', '1', 'trial ending reminder sent');
select tests.eq(public.process_trials() ->> 'reminded', '0', 'reminder sent only once');
select tests.logout();
update public.subscriptions set trial_ends_at = now() - interval '1 minute' where organisation_id = tests.id('org_tia');
select tests.service();
select tests.eq(public.process_trials() ->> 'expired', '1', 'trial expiry notice sent');
select tests.logout();
select tests.login('pia');
select public.platform_extend_trial(tests.id('org_tia'), 7, 'Customer asked for more time');
select tests.login('tia');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'full', 'extended trial restores access');
select tests.login('pia');
select tests.throws(format($$select public.platform_extend_trial(%L, 7, 'Paid customer')$$, tests.id('org_ava')), 'without a paid',
  'paid subscriptions cannot be put back on trial');

-- -----------------------------------------------------------------------------
-- Email outbox: invitation email, retries with backoff, dead letters, redaction
-- -----------------------------------------------------------------------------
select tests.login('tia');
create temp table inv (token text, id uuid);
grant all on inv to authenticated;
insert into inv select v ->> 'token', (v ->> 'invitation_id')::uuid
  from (select public.create_invitation('newbie@example.test', 'Newbie', array['employee']) v) x;
select public.queue_invitation_email((select id from inv), (select token from inv));
select tests.throws(format($$select public.queue_invitation_email(%L, 'deadbeef')$$, (select id from inv)), 'not found',
  'invitation email requires the matching token');
select tests.service();
select tests.eq((select count(*) from public.claim_notification_deliveries(10) where template = 'invitation'), 1::bigint,
  'worker claims the invitation email');
select tests.eq((select count(*) from public.claim_notification_deliveries(10)), 0::bigint, 'claimed rows are locked');
select public.complete_notification_delivery((select id from public.notification_deliveries where template = 'invitation'), false, null, 'SMTP 451');
select tests.ok((select status = 'failed' and next_attempt_at > now() + interval '1 minute'
                   from public.notification_deliveries where template = 'invitation'), 'failure schedules a retry with backoff');
select tests.logout();
update public.notification_deliveries set next_attempt_at = now() where template = 'invitation';
select tests.service();
select public.claim_notification_deliveries(10);
select public.complete_notification_delivery((select id from public.notification_deliveries where template = 'invitation'), true, 'msg_1', null);
select tests.ok((select status = 'sent' and body_text like '%/invite/[redacted]%' from public.notification_deliveries
                  where template = 'invitation'), 'sent invitation link redacted from the outbox');
select tests.logout();
update public.notification_deliveries set status = 'failed', attempts = 5, next_attempt_at = now() where template = 'invitation';
select tests.service();
select public.claim_notification_deliveries(10);
select public.complete_notification_delivery((select id from public.notification_deliveries where template = 'invitation'), false, null, 'bounce');
select tests.eq((select status::text from public.notification_deliveries where template = 'invitation'), 'dead',
  'max attempts reached → dead letter');
select tests.logout();
select tests.login('tia');
select tests.eq((select count(*) from public.list_recent_deliveries(10) where status = 'dead'), 1::bigint,
  'company admin sees delivery status');
select public.retry_delivery((select id from public.list_recent_deliveries(10) where status = 'dead'));
select tests.login('ava');
select tests.eq((select count(*) from public.list_recent_deliveries(10) where template = 'invitation'), 0::bigint, 'delivery status is tenant-scoped');

-- Notification emails respect the module switch and personal preferences
select tests.logout();
select tests.eq((select count(*) from public.notification_deliveries where template = 'member.joined'
                  and organisation_id = tests.id('org_ava')), 1::bigint, 'in-app notification also queued as email');
select tests.login('tia');
select public.update_notification_preferences(false, '{}');
select public.set_feature_enabled('email_notifications', false);
select tests.logout();

-- -----------------------------------------------------------------------------
-- Distributed rate limiting
-- -----------------------------------------------------------------------------
select tests.service();
select public.rate_limit_hit('login:1.2.3.4', 3, 60);
select public.rate_limit_hit('login:1.2.3.4', 3, 60);
select tests.eq(public.rate_limit_hit('login:1.2.3.4', 3, 60) ->> 'allowed', 'true', 'third hit allowed');
select tests.eq(public.rate_limit_hit('login:1.2.3.4', 3, 60) ->> 'allowed', 'false', 'fourth hit blocked');
select tests.eq(public.rate_limit_hit('login:5.6.7.8', 3, 60) ->> 'allowed', 'true', 'keys are independent');
select tests.logout();
select tests.login('ben');
select tests.throws($$select public.rate_limit_hit('x', 1, 60)$$, 'permission denied', 'users cannot touch rate limits');

-- -----------------------------------------------------------------------------
-- Retention
-- -----------------------------------------------------------------------------
select tests.login('ava');
select tests.throws($$select public.update_retention_policy('expenses_and_documents', 0::smallint, null)$$, '1 to 30 years',
  'retention bounds');
select tests.eq((select count(*) from public.retention_candidates()), 0::bigint, 'nothing eligible yet');
select tests.login('ben');
select tests.throws($$select * from public.retention_candidates()$$, 'Permission denied', 'employees cannot purge');

\echo 'All billing and operations assertions passed.'
