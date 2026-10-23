-- =============================================================================
-- Sanqo Expense — 0004 Reference data: currencies, features, plans, permissions, roles
-- Language: PostgreSQL
-- Prices are intentionally NOT set here: Sanqo configures them in Stripe and the
-- Platform console (see docs/CONFIGURATION_CHECKLIST.md).
-- =============================================================================

insert into public.currencies (code, name, minor_units) values
  ('GBP', 'Pound sterling', 2), ('EUR', 'Euro', 2), ('USD', 'US dollar', 2), ('CAD', 'Canadian dollar', 2),
  ('AUD', 'Australian dollar', 2), ('NZD', 'New Zealand dollar', 2), ('CHF', 'Swiss franc', 2),
  ('SEK', 'Swedish krona', 2), ('NOK', 'Norwegian krone', 2), ('DKK', 'Danish krone', 2), ('PLN', 'Polish złoty', 2),
  ('CZK', 'Czech koruna', 2), ('HUF', 'Hungarian forint', 2), ('RON', 'Romanian leu', 2), ('BGN', 'Bulgarian lev', 2),
  ('ISK', 'Icelandic króna', 0), ('TRY', 'Turkish lira', 2), ('JPY', 'Japanese yen', 0), ('CNY', 'Chinese yuan', 2),
  ('HKD', 'Hong Kong dollar', 2), ('SGD', 'Singapore dollar', 2), ('KRW', 'South Korean won', 0),
  ('INR', 'Indian rupee', 2), ('IDR', 'Indonesian rupiah', 2), ('MYR', 'Malaysian ringgit', 2),
  ('PHP', 'Philippine peso', 2), ('THB', 'Thai baht', 2), ('ZAR', 'South African rand', 2), ('BRL', 'Brazilian real', 2),
  ('MXN', 'Mexican peso', 2), ('ILS', 'Israeli new shekel', 2), ('AED', 'UAE dirham', 2), ('SAR', 'Saudi riyal', 2),
  ('QAR', 'Qatari riyal', 2), ('KWD', 'Kuwaiti dinar', 3), ('BHD', 'Bahraini dinar', 3), ('OMR', 'Omani rial', 3),
  ('NGN', 'Nigerian naira', 2), ('KES', 'Kenyan shilling', 2), ('EGP', 'Egyptian pound', 2), ('PKR', 'Pakistani rupee', 2);

insert into public.features (code, name, description, is_core, default_enabled, sort_order) values
  ('expenses', 'Expenses & receipts', 'Expense claims, categories, merchants, secure receipt storage and history.', true, true, 10),
  ('approvals', 'Approvals', 'Single-step approval with rejection reasons and correction requests.', true, true, 20),
  ('audit', 'Audit trail', 'Immutable, tamper-evident audit events.', true, true, 30),
  ('security', 'Security & tenant isolation', 'Authentication, MFA, organisation isolation and rate limiting.', true, true, 40),
  ('notifications_in_app', 'In-app notifications', 'Notification centre inside Sanqo Expense.', true, true, 50),
  ('reports_basic', 'Dashboards & CSV export', 'Dashboards, filters and CSV exports.', true, true, 60),
  ('ai_receipt_scanning', 'AI receipt scanning', 'Read receipts with AI; employees confirm every value.', false, true, 110),
  ('advanced_approvals', 'Multi-step approvals & delegation', 'Configurable multi-step workflows, routing rules and approval delegation.', false, true, 120),
  ('expense_policies', 'Expense policies', 'Spending limits, receipt rules, submission deadlines and justifications.', false, true, 130),
  ('mileage', 'Mileage claims', 'Mileage and travel claims with configurable rates and evidence.', false, true, 140),
  ('multi_currency', 'Multi-currency', 'Foreign-currency expenses with recorded exchange-rate provenance.', false, true, 150),
  ('reimbursements', 'Reimbursements', 'Reimbursement queue, payment batches, payment files and paid status.', false, true, 160),
  ('budgets', 'Budgets & cost centres', 'Budgets per cost centre, department, project or category with alerts.', false, true, 170),
  ('projects', 'Projects', 'Tag expenses to projects and clients, including billable expenses.', false, true, 180),
  ('advanced_reports', 'Advanced reports', 'Excel and PDF reports and evidence packs.', false, true, 190),
  ('email_notifications', 'Email notifications', 'Email alerts for approvals, decisions and budgets.', false, true, 200),
  ('custom_roles', 'Custom roles', 'Create company-specific roles from fine-grained permissions.', false, true, 210);

insert into public.plans (code, name, description, is_public, billing_interval, limits, sort_order) values
  ('trial', 'Free trial', 'Every feature for the trial period.', false, null,
     '{"max_members": 25, "ai_extractions_per_month": 100}', 0),
  ('starter', 'Starter', 'Core expenses and approvals with AI receipt scanning.', true, 'month',
     '{"max_members": 10, "ai_extractions_per_month": 100}', 10),
  ('growth', 'Growth', 'Policies, mileage, multi-currency, reimbursements and multi-step approvals.', true, 'month',
     '{"max_members": 50, "ai_extractions_per_month": 500}', 20),
  ('business', 'Business', 'Everything, including budgets, advanced reports and custom roles.', true, 'month',
     '{"max_members": null, "ai_extractions_per_month": 2000}', 30);

insert into public.plan_features (plan_code, feature_code)
select 'trial', code from public.features where not is_core
union all
select 'starter', unnest(array['ai_receipt_scanning', 'email_notifications'])
union all
select 'growth', unnest(array['ai_receipt_scanning', 'email_notifications', 'expense_policies', 'mileage',
  'multi_currency', 'reimbursements', 'advanced_approvals', 'projects'])
union all
select 'business', code from public.features where not is_core;

insert into public.platform_settings (id) values (true);

insert into public.permissions (code, description, feature_code) values
  ('org.manage_settings', 'Manage company details and settings', null),
  ('org.manage_features', 'Switch optional modules on or off', null),
  ('org.manage_billing', 'Manage plan, billing and invoices', null),
  ('org.view_audit', 'View the audit trail', null),
  ('org.export_data', 'Export all company data', null),
  ('org.manage_retention', 'Manage retention rules and purge eligible records', null),
  ('members.view', 'View the people directory and roles', null),
  ('members.invite', 'Invite people', null),
  ('members.manage', 'Edit people, managers, departments, roles and status', null),
  ('members.manage_privileged', 'Grant or remove administrator roles', null),
  ('roles.manage', 'Create and edit custom roles', 'custom_roles'),
  ('structure.manage', 'Manage departments, cost centres and projects', null),
  ('catalog.manage', 'Manage expense categories', null),
  ('expenses.create_own', 'Create and submit own expenses', null),
  ('expenses.view_team', 'View expenses of direct reports', null),
  ('expenses.view_all', 'View every expense in the company', null),
  ('expenses.approve', 'Approve, reject or return expenses when assigned', null),
  ('expenses.reopen', 'Reopen an approved, unpaid expense for correction', null),
  ('duplicates.review', 'Review possible duplicate expenses', null),
  ('policies.manage', 'Manage expense policies', 'expense_policies'),
  ('workflows.manage', 'Manage approval workflows and delegations', null),
  ('mileage.manage_rates', 'Manage mileage rates', 'mileage'),
  ('fx.manage_rates', 'Manage exchange rates', 'multi_currency'),
  ('reimbursements.manage', 'Manage reimbursement batches and paid status', 'reimbursements'),
  ('budgets.view', 'View budgets', 'budgets'),
  ('budgets.manage', 'Manage budgets', 'budgets'),
  ('reports.view_team', 'Reports for direct reports', null),
  ('reports.view_all', 'Company-wide reports', null);

insert into public.roles (organisation_id, code, name, description, is_privileged, is_system, rank) values
  (null, 'company_admin', 'Company Admin', 'Company Super Admin: settings, people, features, billing and everything else.', true, true, 100),
  (null, 'finance_admin', 'Finance Admin', 'Approves and pays expenses, manages budgets, rates and reports.', true, true, 80),
  (null, 'approver', 'Manager / Approver', 'Approves expenses for their team or when assigned.', false, true, 40),
  (null, 'auditor', 'Auditor', 'Read-only access to all expenses, reports and the audit trail.', true, true, 30),
  (null, 'employee', 'Employee', 'Submits and tracks their own expenses.', false, true, 10);

insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r cross join public.permissions p
 where r.organisation_id is null and r.code = 'company_admin';

insert into public.role_permissions (role_id, permission_code)
select r.id, x.code from public.roles r
  cross join unnest(array['members.view', 'catalog.manage', 'expenses.create_own', 'expenses.view_all',
    'expenses.approve', 'expenses.reopen', 'duplicates.review', 'mileage.manage_rates', 'fx.manage_rates',
    'reimbursements.manage', 'budgets.view', 'budgets.manage', 'reports.view_all', 'reports.view_team',
    'org.view_audit', 'org.export_data']) as x(code)
 where r.organisation_id is null and r.code = 'finance_admin';

insert into public.role_permissions (role_id, permission_code)
select r.id, x.code from public.roles r
  cross join unnest(array['members.view', 'expenses.create_own', 'expenses.view_team', 'expenses.approve',
    'budgets.view', 'reports.view_team']) as x(code)
 where r.organisation_id is null and r.code = 'approver';

insert into public.role_permissions (role_id, permission_code)
select r.id, x.code from public.roles r
  cross join unnest(array['members.view', 'expenses.create_own', 'expenses.view_all', 'budgets.view',
    'reports.view_all', 'reports.view_team', 'org.view_audit']) as x(code)
 where r.organisation_id is null and r.code = 'auditor';

insert into public.role_permissions (role_id, permission_code)
select r.id, 'expenses.create_own' from public.roles r where r.organisation_id is null and r.code = 'employee';
