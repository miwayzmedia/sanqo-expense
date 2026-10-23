-- =============================================================================
-- Sanqo Expense — tenancy, isolation, membership, invitations, MFA, features,
-- subscription access state, platform boundary and audit chain.
-- Language: PostgreSQL. Run via scripts/test-db.sh.
-- =============================================================================

-- People
select tests.user('alice', 'Alice Owner');
select tests.user('bart', 'Bart Owner');
select tests.user('carol', 'Carol Consultant');
select tests.user('dan', 'Dan Employee');
select tests.user('mallory', 'Mallory Unconfirmed', false);
select tests.user('pat', 'Pat Platform');
insert into public.platform_admins (user_id) values (tests.id('pat'));

-- -----------------------------------------------------------------------------
-- Sign-up and provisioning
-- -----------------------------------------------------------------------------
select tests.login('mallory');
select tests.throws($$select public.register_organisation('Mallory Ltd', null, 'GB', 'GBP', 'Europe/London')$$,
  'confirm your email', 'unconfirmed email cannot create a company');
select tests.logout();

select tests.login('alice');
select tests.throws($$select public.register_organisation('X', null, 'GB', 'GBP', 'Europe/London')$$, 'company name',
  'company name validated');
select tests.throws($$select public.register_organisation('Acme', null, 'GB', 'XXX', 'Europe/London')$$, 'supported currency',
  'currency validated');
select tests.throws($$select public.register_organisation('Acme', null, 'GB', 'GBP', 'Mars/Olympus')$$, 'time zone',
  'time zone validated');
select tests.logout();

select tests.company('alice', 'Acme Studio', 'GBP', '[
  {"key":"dan","name":"Dan Employee","roles":["employee"],"manager":"alice"},
  {"key":"carol","name":"Carol Consultant","roles":["approver"]}]');
select tests.company('bart', 'Beta Builders', 'EUR', '[{"key":"carol","name":"Carol Consultant","roles":["finance_admin"]}]');

select tests.eq((select count(*) from public.expense_categories where organisation_id = tests.id('org_alice')), 13::bigint,
  'industry-neutral categories provisioned');
select tests.eq((select status::text from public.subscriptions where organisation_id = tests.id('org_alice')), 'trialing',
  'new company starts a trial');
select tests.ok((select trial_ends_at > now() + interval '13 days' from public.subscriptions where organisation_id = tests.id('org_alice')),
  'trial lasts the configured 14 days');
select tests.eq((select count(*) from public.approval_workflows where organisation_id = tests.id('org_alice') and is_default), 1::bigint,
  'default workflow provisioned');
select tests.eq((select count(*) from public.mileage_rates where organisation_id = tests.id('org_alice')), 3::bigint,
  'GBP company gets editable HMRC mileage defaults');
select tests.eq((select count(*) from public.mileage_rates where organisation_id = tests.id('org_bart')), 0::bigint,
  'EUR company gets no UK mileage defaults');
select tests.eq((select base_currency::text from public.organisation_settings where organisation_id = tests.id('org_bart')), 'EUR',
  'base currency from sign-up');

-- -----------------------------------------------------------------------------
-- Session context and multi-organisation membership
-- -----------------------------------------------------------------------------
select tests.login('alice');
select tests.eq((public.my_context() ->> 'current_org_id')::uuid, tests.id('org_alice'), 'owner lands in their company');
select tests.ok((public.my_context() -> 'current' -> 'permissions') ? 'org.manage_billing', 'owner has admin permissions at aal2');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'full', 'trial gives full access');

select tests.login('alice', 'aal1');
select tests.eq(jsonb_array_length(public.my_context() -> 'current' -> 'permissions'), 0,
  'privileged role grants nothing before MFA');
select tests.throws($$select public.create_invitation('x@example.test', 'X', array['employee'])$$, 'Permission denied',
  'admin actions need aal2');

select tests.login('carol');
select tests.eq(jsonb_array_length(public.my_context() -> 'organisations'), 2, 'multi-org user sees both companies');
select tests.eq((public.my_context() ->> 'current_org_id')::uuid, tests.id('org_bart'), 'last accepted invitation is active');
select tests.ok((public.my_context() -> 'current' -> 'permissions') ? 'reimbursements.manage', 'finance role in Beta');
select tests.eq((select count(*) from public.organisation_settings), 1::bigint, 'only the active company''s settings are visible');
select public.switch_organisation(tests.id('org_alice'));
select tests.eq((public.my_context() ->> 'current_org_id')::uuid, tests.id('org_alice'), 'switched to Acme');
select tests.ok(not ((public.my_context() -> 'current' -> 'permissions') ? 'reimbursements.manage'),
  'roles do not leak across companies');
select tests.ok((public.my_context() -> 'current' -> 'permissions') ? 'expenses.approve', 'approver role in Acme');
select tests.eq((select base_currency::text from public.organisation_settings), 'GBP', 'settings follow the active company');

select tests.login('dan');
select tests.throws(format($$select public.switch_organisation(%L)$$, tests.id('org_bart')), 'not an active member',
  'cannot switch into a company you do not belong to');

-- -----------------------------------------------------------------------------
-- Cross-tenant isolation (RLS) — Bart (Beta) against Acme's data
-- -----------------------------------------------------------------------------
select tests.login('dan');
select public.save_expense_draft(null, jsonb_build_object('description', 'Train to client', 'amount_minor', 4250,
  'expense_date', current_date - 1, 'category_id', (select id from public.expense_categories where name = 'Travel')));
select tests.put('acme_expense', (select id from public.expenses limit 1));

select tests.login('bart');
select tests.eq((select count(*) from public.organisations), 1::bigint, 'Beta owner sees only Beta');
select tests.eq((select count(*) from public.expenses), 0::bigint, 'no Acme expenses visible');
select tests.eq((select count(*) from public.expense_categories where organisation_id = tests.id('org_alice')), 0::bigint,
  'no Acme categories visible');
select tests.eq((select count(*) from public.memberships where organisation_id = tests.id('org_alice')), 0::bigint,
  'no Acme directory visible');
select tests.eq((select count(*) from public.profiles where id = tests.id('dan')), 0::bigint, 'no Acme people visible');
select tests.eq((select count(*) from public.audit_logs where organisation_id = tests.id('org_alice')), 0::bigint,
  'no Acme audit visible');
select tests.throws(format($$select public.save_expense_draft(%L, '{"description":"hijack"}')$$, tests.id('acme_expense')),
  'not found', 'cannot edit another tenant''s expense by id');
select tests.logout();
select tests.put('acme_travel', (select id from public.expense_categories where organisation_id = tests.id('org_alice') and name = 'Travel'));
select tests.login('bart');
select tests.throws(format($$select public.upsert_category(%L, 'Pwned', null, null, 1, true)$$, tests.id('acme_travel')),
  'not found', 'cannot edit another tenant''s category by id');
select tests.throws(format($$select public.update_member(%L, '{"job_title":"CEO"}')$$, tests.id('dan')), 'not found',
  'cannot edit another tenant''s member');
select tests.throws(format($$select public.set_member_status(%L, 'suspended', 'nope')$$, tests.id('dan')), 'not found',
  'cannot suspend another tenant''s member');
select tests.throws(format($$select public.decide_expense(%L, 'approved', null)$$, tests.id('acme_expense')), 'not found',
  'cannot decide another tenant''s expense');
select tests.throws(format($$select public.add_expense_comment(%L, 'hi')$$, tests.id('acme_expense')), 'not found',
  'cannot comment on another tenant''s expense');
select tests.throws(format($$select * from public.check_expense_duplicates(%L)$$, tests.id('acme_expense')), 'not found',
  'cannot probe another tenant''s expense for duplicates');

-- Direct table writes are impossible for users.
select tests.throws($$insert into public.expenses (organisation_id, reference, reference_number, employee_id, created_by,
  currency, base_currency) values (gen_random_uuid(), 'X', 1, gen_random_uuid(), gen_random_uuid(), 'GBP', 'GBP')$$,
  'permission denied', 'no INSERT grant on expenses');
select tests.throws($$update public.organisations set name = 'Hacked'$$, 'permission denied', 'no UPDATE grant on organisations');
select tests.throws($$delete from public.audit_logs$$, 'permission denied', 'no DELETE grant on audit logs');
select tests.throws($$select * from public.platform_admins$$, 'permission denied', 'platform admin table hidden');
select tests.throws($$select * from public.stripe_events$$, 'permission denied', 'stripe events hidden');
select tests.throws($$select * from public.notification_deliveries$$, 'permission denied', 'outbox hidden');
select tests.throws($$select public.register_document(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'a', 'b',
  'application/pdf', 1, repeat('a', 64), 1, 'receipt')$$, 'permission denied', 'users cannot call service-only functions');

select tests.anon();
select tests.throws($$select * from public.organisations$$, 'permission denied', 'anonymous users read nothing');
select tests.eq(public.get_invitation('nope'), null::jsonb, 'invalid invitation token reveals nothing');

-- -----------------------------------------------------------------------------
-- Visibility inside a company
-- -----------------------------------------------------------------------------
select tests.login('carol');
select public.switch_organisation(tests.id('org_alice'));
select tests.eq((select count(*) from public.expenses), 0::bigint, 'approver does not see unassigned drafts');
select tests.login('alice');
select tests.eq((select count(*) from public.expenses), 1::bigint, 'admin (view_all) sees company expenses');
select tests.eq((select count(*) from public.memberships), 3::bigint, 'directory shows the active company');

-- -----------------------------------------------------------------------------
-- Invitations
-- -----------------------------------------------------------------------------
select tests.user('erin', 'Erin New');
select tests.user('frank', 'Frank Other');
select tests.login('alice');
select tests.put('inv1', (public.create_invitation('erin@example.test', 'Erin New', array['employee']) ->> 'invitation_id')::uuid);
create temp table tokens (k text primary key, token text);
grant all on tokens to authenticated;
insert into tokens values ('erin', (public.resend_invitation(tests.id('inv1')) ->> 'token'));
select tests.ok(public.get_invitation((select token from tokens where k = 'erin')) ->> 'usable' = 'true', 'invitation landing details');

select tests.login('frank');
select tests.throws(format($$select public.accept_invitation(%L)$$, (select token from tokens where k = 'erin')),
  'different email', 'invitation bound to the invited email');
select tests.login('erin');
select public.accept_invitation((select token from tokens where k = 'erin'));
select tests.eq((select status::text from public.memberships where user_id = tests.id('erin')), 'active', 'invitation accepted');
select tests.throws(format($$select public.accept_invitation(%L)$$, (select token from tokens where k = 'erin')),
  'already been used', 'invitation tokens are single-use');
select tests.throws($$select public.create_invitation('zed@example.test', 'Zed', array['employee'])$$, 'Permission denied',
  'employees cannot invite');

select tests.login('alice');
insert into tokens values ('old', (public.create_invitation('frank@example.test', 'Frank', array['employee']) ->> 'token'));
select tests.put('inv2', (select id from public.invitations where email = 'frank@example.test' and revoked_at is null));
insert into tokens values ('new', (public.resend_invitation(tests.id('inv2')) ->> 'token'));
select tests.login('frank');
select tests.throws(format($$select public.accept_invitation(%L)$$, (select token from tokens where k = 'old')),
  'not valid', 'resending invalidates the previous link');
select tests.login('alice');
select public.revoke_invitation(tests.id('inv2'));
select tests.login('frank');
select tests.throws(format($$select public.accept_invitation(%L)$$, (select token from tokens where k = 'new')),
  'not valid', 'revoked invitation cannot be used');
select tests.logout();
update public.invitations set expires_at = now() - interval '1 minute', revoked_at = null where id = tests.id('inv2');
select tests.login('frank');
select tests.throws(format($$select public.accept_invitation(%L)$$, (select token from tokens where k = 'new')),
  'expired', 'expired invitation rejected');
select tests.logout();
select tests.eq((select count(*) from public.audit_logs where event like 'invitation.%' and before_data ? 'token_hash'), 0::bigint,
  'token hashes never copied into the audit log');

-- Approvers can invite? (no) and cannot grant admin roles
select tests.login('carol');
select tests.throws($$select public.create_invitation('x@example.test', 'X', array['company_admin'])$$, 'Permission denied',
  'approver cannot invite');

-- -----------------------------------------------------------------------------
-- Member management guards
-- -----------------------------------------------------------------------------
select tests.login('alice');
select tests.throws(format($$select public.set_member_roles(%L, array['employee'])$$, tests.id('alice')),
  'at least one active Company Admin', 'last Company Admin cannot be removed');
select tests.throws(format($$select public.update_member(%L, jsonb_build_object('manager_user_id', %L))$$,
  tests.id('alice'), tests.id('dan')), 'management loop', 'management cycles rejected');
select tests.throws(format($$select public.set_member_status(%L, 'suspended', 'x')$$, tests.id('alice')),
  'own status', 'cannot suspend yourself');
select public.set_member_status(tests.id('dan'), 'suspended', 'Leaving soon');
select tests.login('dan');
select tests.eq(public.my_context() ->> 'current_org_id', null, 'suspended member has no active company');
select tests.eq((select count(*) from public.expenses), 0::bigint, 'suspended member reads nothing');
select tests.throws($$select public.save_expense_draft(null, '{}')$$, 'not an active member', 'suspended member cannot write');
select tests.login('alice');
select public.set_member_status(tests.id('dan'), 'active', 'Back');

-- Carol: suspended in Beta → falls back to Acme automatically
select tests.login('bart');
select public.set_member_status(tests.id('carol'), 'suspended', 'Contract paused');
select tests.login('carol');
select public.switch_organisation(tests.id('org_alice'));
select tests.throws(format($$select public.switch_organisation(%L)$$, tests.id('org_bart')), 'not an active member',
  'cannot switch into a company where you are suspended');
select tests.eq((public.my_context() ->> 'current_org_id')::uuid, tests.id('org_alice'), 'falls back to remaining membership');

-- -----------------------------------------------------------------------------
-- Feature control hierarchy
-- -----------------------------------------------------------------------------
select tests.login('alice');
select tests.throws($$select public.set_feature_enabled('audit', false)$$, 'core feature', 'core features cannot be disabled');
select public.set_feature_enabled('mileage', false);
select tests.eq((public.my_context() -> 'current' -> 'features' ->> 'mileage')::boolean, false, 'company switched mileage off');
select tests.throws($$select public.save_expense_draft(null, '{"expense_type":"mileage"}')$$, 'mileage feature is not enabled',
  'server refuses a disabled module');
select public.set_feature_enabled('mileage', true);

select tests.login('pat');
select public.platform_set_plan(tests.id('org_alice'), 'starter', true, 'Moved to Starter for test');
select tests.login('alice');
select tests.eq((public.my_context() -> 'current' -> 'features' ->> 'budgets')::boolean, false, 'Starter plan excludes budgets');
select tests.throws($$select public.set_feature_enabled('budgets', true)$$, 'not included in your plan',
  'cannot enable a feature outside the plan');

select tests.login('pat');
select public.platform_set_entitlement(tests.id('org_alice'), 'budgets', 'grant', 'Pilot of budgets');
select tests.login('alice');
select tests.eq((public.my_context() -> 'current' -> 'features' ->> 'budgets')::boolean, true, 'platform grant overrides plan');
select tests.login('pat');
select public.platform_set_feature_availability('budgets', false, 'Incident: budgets paused');
select tests.login('alice');
select tests.eq((public.my_context() -> 'current' -> 'features' ->> 'budgets')::boolean, false,
  'global kill-switch beats entitlement');
select tests.login('pat');
select public.platform_set_feature_availability('budgets', true, 'Incident resolved');
select public.platform_set_entitlement(tests.id('org_alice'), 'budgets', null, 'Pilot over');
select public.platform_set_plan(tests.id('org_alice'), 'trial', false, 'Back to trial');
select tests.logout();
select tests.ok((select count(*) from public.audit_logs where organisation_id = tests.id('org_alice') and actor_is_platform) >= 4,
  'platform actions mirrored into the tenant audit trail');

-- -----------------------------------------------------------------------------
-- Platform boundary
-- -----------------------------------------------------------------------------
select tests.login('pat', 'aal1');
select tests.throws($$select public.platform_overview()$$, 'two-step verification', 'platform admin requires aal2');
select tests.login('alice');
select tests.throws($$select public.platform_overview()$$, 'Platform administrator', 'company admins are not platform admins');
select tests.login('pat');
select tests.ok((public.platform_overview() ->> 'organisations')::int = 2, 'platform overview counts tenants');
select tests.eq((select count(*) from public.platform_list_organisations()), 2::bigint, 'platform lists tenants');
select tests.eq((select count(*) from public.expenses), 0::bigint, 'platform admin cannot read tenant expenses');
select tests.eq((select count(*) from public.profiles where id <> tests.id('pat')), 0::bigint,
  'platform admin cannot browse tenant people');
select tests.ok(public.platform_get_organisation(tests.id('org_alice')) -> 'organisation' ->> 'name' = 'Acme Studio',
  'platform sees tenant metadata');
select tests.ok(not (public.platform_get_organisation(tests.id('org_alice'))::text ~ '4250'),
  'tenant metadata contains no expense amounts');
select tests.throws($$select public.platform_set_organisation_status(gen_random_uuid(), 'suspended', 'x')$$, 'reason',
  'platform actions need a reason');
select public.platform_set_organisation_status(tests.id('org_bart'), 'suspended', 'Unpaid invoices, test');
select tests.login('bart');
select tests.eq(public.my_context() ->> 'current_org_id', null, 'suspended tenant is inaccessible');
select tests.login('pat');
select public.platform_set_organisation_status(tests.id('org_bart'), 'active', 'Resolved, test');

-- -----------------------------------------------------------------------------
-- Subscription access state
-- -----------------------------------------------------------------------------
select tests.logout();
update public.subscriptions set trial_ends_at = now() - interval '1 hour' where organisation_id = tests.id('org_alice');
select tests.login('dan');
select tests.eq(public.my_context() -> 'current' ->> 'access_state', 'read_only', 'expired trial is read-only');
select tests.throws($$select public.save_expense_draft(null, '{"description":"x"}')$$, 'read-only', 'no new expenses when read-only');
select tests.eq((select count(*) from public.expenses), 1::bigint, 'historical data still readable');
select tests.logout();
update public.subscriptions set trial_ends_at = now() + interval '14 days' where organisation_id = tests.id('org_alice');

-- Seat limit
update public.plans set limits = '{"max_members": 4}' where code = 'trial';
select tests.login('alice');
select tests.throws($$select public.create_invitation('seat@example.test', 'Seat', array['employee'])$$, 'plan allows 4',
  'seat limit enforced on invitation');
select tests.logout();
update public.plans set limits = '{"max_members": 25, "ai_extractions_per_month": 100}' where code = 'trial';

-- -----------------------------------------------------------------------------
-- Custom roles cannot escalate privileges
-- -----------------------------------------------------------------------------
select tests.login('alice');
select public.upsert_custom_role(null, 'site_lead', 'Site lead', 'Approves for a team', array['expenses.create_own', 'expenses.approve']);
select tests.ok(exists (select 1 from public.roles where code = 'site_lead' and rank < 100), 'custom role ranked below creator');
select tests.throws($$select public.upsert_custom_role(null, 'company_admin', 'X', null, array['expenses.create_own'])$$,
  'different role code', 'cannot shadow a system role');

-- -----------------------------------------------------------------------------
-- Audit chain is tamper-evident
-- -----------------------------------------------------------------------------
select tests.login('alice');
select tests.eq(public.verify_audit_chain() ->> 'intact', 'true', 'audit chain intact');
select tests.logout();
alter table public.audit_logs disable trigger trg_audit_logs_immutable;
update public.audit_logs set reason = 'tampered' where id = (select min(id) + 3 from public.audit_logs where organisation_id = tests.id('org_alice'));
alter table public.audit_logs enable trigger trg_audit_logs_immutable;
select tests.login('alice');
select tests.eq(public.verify_audit_chain() ->> 'intact', 'false', 'tampering detected');
select tests.logout();
select tests.throws($$update public.audit_logs set reason = 'x'$$, 'append-only', 'audit rows immutable even for the owner role');

\echo 'All tenancy and access assertions passed.'
