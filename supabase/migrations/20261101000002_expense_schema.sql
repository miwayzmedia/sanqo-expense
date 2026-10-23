-- =============================================================================
-- Sanqo Expense — 0002 Expense domain schema
-- Language: PostgreSQL
-- Expenses, receipts, AI extraction, duplicates, policies, approval workflows,
-- delegations, mileage, exchange rates, budgets, reimbursements, notifications.
-- =============================================================================

create type public.expense_type as enum ('standard', 'mileage');
create type public.expense_status as enum
  ('draft', 'submitted', 'changes_requested', 'approved', 'rejected', 'archived');
create type public.reimbursement_status as enum ('not_applicable', 'unpaid', 'scheduled', 'paid');
create type public.paid_with as enum ('personal_funds', 'company_card', 'company_account');
create type public.document_kind as enum ('receipt', 'invoice', 'mileage_evidence', 'other');
create type public.extraction_status as enum ('succeeded', 'failed', 'unsupported');
create type public.duplicate_reason as enum
  ('same_document_hash', 'same_merchant_receipt_number', 'same_merchant_date_amount');
create type public.duplicate_review_status as enum ('open', 'confirmed_duplicate', 'not_duplicate');
create type public.approver_type as enum ('manager', 'role', 'user', 'cost_centre_owner');
create type public.approval_step_status as enum
  ('waiting', 'open', 'approved', 'rejected', 'changes_requested', 'cancelled');
create type public.approval_decision as enum ('approved', 'rejected', 'changes_requested');
create type public.policy_rule_type as enum
  ('max_amount', 'receipt_required_over', 'max_age_days', 'justification_required_over', 'category_blocked');
create type public.policy_severity as enum ('warn', 'block');
create type public.budget_scope as enum ('organisation', 'department', 'cost_centre', 'project', 'category');
create type public.budget_action as enum ('warn', 'block', 'extra_approval');
create type public.batch_status as enum ('open', 'paid', 'cancelled');
create type public.delivery_status as enum ('queued', 'sending', 'sent', 'failed', 'dead', 'skipped');

-- -----------------------------------------------------------------------------
-- Catalogue
-- -----------------------------------------------------------------------------
create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 80),
  description text check (description is null or length(description) <= 500),
  gl_code text check (gl_code is null or length(gl_code) <= 40),
  sort_order integer not null default 100,
  is_active boolean not null default true,
  -- The "Other" category always exists and can never be deactivated.
  is_other boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name),
  unique (id, organisation_id)
);
create unique index expense_categories_one_other on public.expense_categories (organisation_id) where is_other;

create table public.merchants (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 200),
  normalised_name text generated always as (lower(regexp_replace(trim(name), '\s+', ' ', 'g'))) stored,
  tax_number text check (tax_number is null or length(tax_number) <= 60),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (organisation_id, normalised_name),
  unique (id, organisation_id)
);
create index merchants_name_trgm on public.merchants using gin (name extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Exchange rates. rate = units of to_currency per 1 unit of from_currency.
-- organisation_id NULL = platform-wide reference rate (e.g. ECB).
-- -----------------------------------------------------------------------------
create table public.exchange_rates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id),
  from_currency char(3) not null references public.currencies(code),
  to_currency char(3) not null references public.currencies(code),
  rate numeric(24, 12) not null check (rate > 0),
  rate_date date not null,
  source text not null check (length(source) between 2 and 40),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (from_currency <> to_currency),
  unique nulls not distinct (organisation_id, from_currency, to_currency, rate_date, source)
);
create index exchange_rates_lookup_idx on public.exchange_rates (from_currency, to_currency, rate_date desc);

-- -----------------------------------------------------------------------------
-- Mileage rates. rate_minor = minor units of `currency` per unit of distance
-- (fractional pence allowed, e.g. 45.0000). Optional tier after a yearly threshold.
-- -----------------------------------------------------------------------------
create table public.mileage_rates (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 80),
  vehicle_type text not null check (vehicle_type in ('car', 'van', 'motorcycle', 'bicycle', 'other')),
  unit text not null check (unit in ('mile', 'km')),
  currency char(3) not null references public.currencies(code),
  rate_minor numeric(12, 4) not null check (rate_minor > 0),
  threshold_units numeric(12, 2) check (threshold_units is null or threshold_units > 0),
  rate_after_threshold_minor numeric(12, 4) check (rate_after_threshold_minor is null or rate_after_threshold_minor > 0),
  valid_from date not null,
  valid_to date,
  is_active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  unique (id, organisation_id),
  check (valid_to is null or valid_to >= valid_from),
  check ((threshold_units is null) = (rate_after_threshold_minor is null))
);

-- -----------------------------------------------------------------------------
-- Policies
-- -----------------------------------------------------------------------------
create table public.expense_policies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  description text check (description is null or length(description) <= 1000),
  rule_type public.policy_rule_type not null,
  -- null = all categories
  category_id uuid,
  -- null = all expense types
  expense_type public.expense_type,
  threshold_minor bigint check (threshold_minor is null or threshold_minor >= 0),
  threshold_days integer check (threshold_days is null or threshold_days between 1 and 3650),
  severity public.policy_severity not null default 'warn',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id),
  check (
    (rule_type in ('max_amount', 'receipt_required_over', 'justification_required_over') and threshold_minor is not null)
    or (rule_type = 'max_age_days' and threshold_days is not null)
    or (rule_type = 'category_blocked' and category_id is not null)
  )
);

-- -----------------------------------------------------------------------------
-- Approval workflows (templates)
-- -----------------------------------------------------------------------------
create table public.approval_workflows (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  description text,
  priority integer not null default 100,
  is_default boolean not null default false,
  is_active boolean not null default true,
  -- Matching conditions (all optional; base-currency amounts)
  min_amount_minor bigint check (min_amount_minor is null or min_amount_minor >= 0),
  max_amount_minor bigint check (max_amount_minor is null or max_amount_minor > 0),
  category_ids uuid[] not null default '{}',
  department_ids uuid[] not null default '{}',
  expense_type public.expense_type,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  check (max_amount_minor is null or min_amount_minor is null or max_amount_minor > min_amount_minor)
);
create unique index approval_workflows_one_default on public.approval_workflows (organisation_id)
  where is_default and is_active;

create table public.approval_workflow_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  workflow_id uuid not null,
  step_order smallint not null check (step_order between 1 and 10),
  name text not null check (length(trim(name)) between 1 and 80),
  approver_type public.approver_type not null,
  role_code text,
  approver_user_id uuid,
  required_approvals smallint not null default 1 check (required_approvals between 1 and 5),
  unique (workflow_id, step_order),
  foreign key (workflow_id, organisation_id) references public.approval_workflows(id, organisation_id) on delete cascade,
  foreign key (approver_user_id, organisation_id) references public.memberships(user_id, organisation_id),
  check ((approver_type = 'role') = (role_code is not null)),
  check ((approver_type = 'user') = (approver_user_id is not null))
);

create table public.approval_delegations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  delegator_user_id uuid not null,
  delegate_user_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text check (reason is null or length(reason) <= 500),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id),
  foreign key (delegator_user_id, organisation_id) references public.memberships(user_id, organisation_id),
  foreign key (delegate_user_id, organisation_id) references public.memberships(user_id, organisation_id),
  check (delegator_user_id <> delegate_user_id),
  check (ends_at > starts_at),
  check (ends_at - starts_at <= interval '366 days')
);
create index approval_delegations_lookup on public.approval_delegations (organisation_id, delegate_user_id)
  where revoked_at is null;

-- -----------------------------------------------------------------------------
-- Expenses
-- -----------------------------------------------------------------------------
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  reference text not null,
  reference_number bigint not null,
  employee_id uuid not null,
  created_by uuid not null,
  expense_type public.expense_type not null default 'standard',
  -- The employee's own description. Never written by AI.
  description text not null default '' check (length(description) <= 2000),
  category_id uuid,
  merchant_id uuid,
  merchant_name text check (merchant_name is null or length(merchant_name) <= 200),
  receipt_number text check (receipt_number is null or length(receipt_number) <= 100),
  normalised_receipt_number text generated always as
    (nullif(upper(regexp_replace(coalesce(receipt_number, ''), '[^A-Za-z0-9]', '', 'g')), '')) stored,
  expense_date date,
  -- Original transaction amount
  currency char(3) not null references public.currencies(code),
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  tax_minor bigint check (tax_minor is null or tax_minor >= 0),
  -- Conversion to the organisation's base currency (frozen at submission)
  base_currency char(3) not null references public.currencies(code),
  fx_rate numeric(24, 12) check (fx_rate is null or fx_rate > 0),
  fx_rate_date date,
  fx_source text,
  fx_rate_id uuid references public.exchange_rates(id),
  base_amount_minor bigint check (base_amount_minor is null or base_amount_minor > 0),
  paid_with public.paid_with not null default 'personal_funds',
  department_id uuid,
  cost_centre_id uuid,
  project_id uuid,
  is_billable boolean not null default false,
  status public.expense_status not null default 'draft',
  reimbursement_status public.reimbursement_status not null default 'not_applicable',
  -- Review flags: [{source, code, severity, message, ...}] from policies, budgets,
  -- duplicates, currency and receipt checks. Shown to approvers.
  flags jsonb not null default '[]'::jsonb check (jsonb_typeof(flags) = 'array'),
  justification text check (justification is null or length(justification) <= 2000),
  has_open_duplicate_flag boolean not null default false,
  current_round smallint not null default 0,
  employee_confirmed_at timestamptz,
  submitted_at timestamptz,
  decided_at timestamptz,
  approved_at timestamptz,
  rejected_at timestamptz,
  reimbursed_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, reference),
  unique (organisation_id, reference_number),
  unique (id, organisation_id),
  foreign key (employee_id, organisation_id) references public.memberships(user_id, organisation_id),
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id),
  foreign key (merchant_id, organisation_id) references public.merchants(id, organisation_id),
  foreign key (department_id, organisation_id) references public.departments(id, organisation_id),
  foreign key (cost_centre_id, organisation_id) references public.cost_centres(id, organisation_id),
  foreign key (project_id, organisation_id) references public.projects(id, organisation_id),
  check (tax_minor is null or amount_minor is null or tax_minor <= amount_minor),
  check (currency <> base_currency or fx_rate is null or fx_rate = 1)
);
create index expenses_org_status_idx on public.expenses (organisation_id, status);
create index expenses_employee_idx on public.expenses (organisation_id, employee_id, created_at desc);
create index expenses_date_idx on public.expenses (organisation_id, expense_date);
create index expenses_category_idx on public.expenses (category_id);
create index expenses_cost_centre_idx on public.expenses (cost_centre_id);
create index expenses_project_idx on public.expenses (project_id);
create index expenses_reimb_idx on public.expenses (organisation_id, reimbursement_status) where status = 'approved';
create index expenses_desc_trgm on public.expenses using gin (description extensions.gin_trgm_ops);
create index expenses_dupe_lookup on public.expenses (organisation_id, merchant_id, expense_date, amount_minor);

create table public.mileage_details (
  expense_id uuid primary key,
  organisation_id uuid not null,
  from_place text not null check (length(trim(from_place)) between 1 and 200),
  to_place text not null check (length(trim(to_place)) between 1 and 200),
  via text check (via is null or length(via) <= 500),
  is_round_trip boolean not null default false,
  -- Total distance claimed (already doubled for round trips)
  distance numeric(10, 2) not null check (distance > 0 and distance <= 10000),
  unit text not null check (unit in ('mile', 'km')),
  vehicle_type text not null,
  rate_id uuid not null,
  -- Calculation evidence: [{units, rate_minor, amount_minor}] and year-to-date distance before this claim
  calculation jsonb not null,
  odometer_start integer check (odometer_start is null or odometer_start >= 0),
  odometer_end integer check (odometer_end is null or odometer_end >= 0),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id) on delete cascade,
  foreign key (rate_id, organisation_id) references public.mileage_rates(id, organisation_id),
  check (odometer_end is null or odometer_start is null or odometer_end > odometer_start)
);

-- -----------------------------------------------------------------------------
-- Documents (original evidence — immutable once registered)
-- -----------------------------------------------------------------------------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  uploaded_by uuid not null references public.profiles(id),
  storage_bucket text not null default 'receipts',
  storage_path text not null unique,
  original_filename text not null check (length(original_filename) between 1 and 255),
  mime_type text not null check (mime_type in
    ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  page_count integer check (page_count is null or page_count > 0),
  kind public.document_kind not null default 'receipt',
  created_at timestamptz not null default now(),
  unique (id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  check (storage_path like organisation_id::text || '/' || expense_id::text || '/%')
);
create index documents_expense_idx on public.documents (expense_id);
create index documents_hash_idx on public.documents (organisation_id, sha256);

create table public.document_extractions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  document_id uuid not null,
  expense_id uuid not null,
  status public.extraction_status not null,
  provider text not null,
  model text,
  result jsonb,
  error_message text,
  requested_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  foreign key (document_id, organisation_id) references public.documents(id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create index document_extractions_doc_idx on public.document_extractions (document_id, created_at desc);

create table public.duplicate_flags (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  matched_expense_id uuid not null,
  reason public.duplicate_reason not null,
  status public.duplicate_review_status not null default 'open',
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  unique (expense_id, matched_expense_id, reason),
  check (expense_id <> matched_expense_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  foreign key (matched_expense_id, organisation_id) references public.expenses(id, organisation_id)
);

create table public.expense_comments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  author_id uuid not null references public.profiles(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create index expense_comments_expense_idx on public.expense_comments (expense_id, created_at);

-- -----------------------------------------------------------------------------
-- Approval instances (per expense, per submission round) and decisions
-- -----------------------------------------------------------------------------
create table public.approval_steps (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  round smallint not null,
  step_order smallint not null,
  name text not null,
  source text not null default 'workflow' check (source in ('workflow', 'budget', 'default')),
  workflow_id uuid,
  approver_type public.approver_type not null,
  role_code text,
  approver_user_id uuid,
  required_approvals smallint not null default 1,
  -- Resolved when the step opens; never contains the submitter.
  eligible_user_ids uuid[] not null default '{}',
  escalated boolean not null default false,
  status public.approval_step_status not null default 'waiting',
  opened_at timestamptz,
  completed_at timestamptz,
  unique (expense_id, round, step_order),
  unique (id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create index approval_steps_open_idx on public.approval_steps (organisation_id) where status = 'open';
create index approval_steps_eligible_idx on public.approval_steps using gin (eligible_user_ids) where status = 'open';

create table public.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  step_id uuid not null,
  round smallint not null,
  decided_by uuid not null references public.profiles(id),
  -- Set when the decision was made by a delegate on behalf of an eligible approver.
  on_behalf_of uuid references public.profiles(id),
  decision public.approval_decision not null,
  comment text check (comment is null or length(comment) <= 2000),
  decided_at timestamptz not null default now(),
  foreign key (step_id, organisation_id) references public.approval_steps(id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  check (decision = 'approved' or length(trim(coalesce(comment, ''))) > 0)
);
create index approval_decisions_expense_idx on public.approval_decisions (expense_id, decided_at);
create unique index approval_decisions_one_per_person on public.approval_decisions (step_id, decided_by);

-- -----------------------------------------------------------------------------
-- Budgets (base-currency amounts)
-- -----------------------------------------------------------------------------
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  scope_type public.budget_scope not null,
  scope_id uuid,
  period_start date not null,
  period_end date not null,
  currency char(3) not null references public.currencies(code),
  amount_minor bigint not null check (amount_minor > 0),
  alert_threshold_pct smallint not null default 80 check (alert_threshold_pct between 1 and 100),
  over_budget_action public.budget_action not null default 'warn',
  owner_user_id uuid,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id),
  foreign key (owner_user_id, organisation_id) references public.memberships(user_id, organisation_id),
  check (period_end >= period_start),
  check ((scope_type = 'organisation') = (scope_id is null))
);
create index budgets_scope_idx on public.budgets (organisation_id, scope_type, scope_id) where is_active;

create table public.budget_alerts (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  budget_id uuid not null,
  threshold_pct smallint not null,
  committed_minor bigint not null,
  triggered_by_expense uuid,
  created_at timestamptz not null default now(),
  unique (budget_id, threshold_pct),
  foreign key (budget_id, organisation_id) references public.budgets(id, organisation_id)
);

-- -----------------------------------------------------------------------------
-- Reimbursements (no money moves inside Sanqo; "paid" is a recorded confirmation)
-- -----------------------------------------------------------------------------
create table public.reimbursement_batches (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  reference text not null,
  status public.batch_status not null default 'open',
  currency char(3) not null references public.currencies(code),
  total_minor bigint not null default 0 check (total_minor >= 0),
  item_count integer not null default 0,
  notes text check (notes is null or length(notes) <= 1000),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  exported_at timestamptz,
  paid_on date,
  payment_method text check (payment_method is null or length(payment_method) <= 60),
  payment_reference text check (payment_reference is null or length(payment_reference) <= 120),
  marked_paid_by uuid references public.profiles(id),
  marked_paid_at timestamptz,
  cancelled_by uuid references public.profiles(id),
  cancelled_at timestamptz,
  cancel_reason text,
  unique (organisation_id, reference),
  unique (id, organisation_id),
  check (status <> 'paid' or (paid_on is not null and payment_reference is not null and marked_paid_by is not null)),
  check (status <> 'cancelled' or (cancelled_at is not null and cancel_reason is not null))
);

create table public.reimbursement_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  batch_id uuid not null,
  expense_id uuid not null,
  employee_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (batch_id, organisation_id) references public.reimbursement_batches(id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create unique index reimbursement_items_one_active on public.reimbursement_items (expense_id) where is_active;
create index reimbursement_items_batch_idx on public.reimbursement_items (batch_id);

-- -----------------------------------------------------------------------------
-- Notifications (in-app) and delivery outbox (email)
-- -----------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id),
  user_id uuid not null references public.profiles(id),
  type text not null,
  title text not null,
  body text,
  link text check (link is null or link ~ '^/[A-Za-z0-9/_?=&.-]*$'),
  expense_id uuid references public.expenses(id),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

create table public.notification_preferences (
  organisation_id uuid not null references public.organisations(id),
  user_id uuid not null,
  email_enabled boolean not null default true,
  muted_types text[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (organisation_id, user_id),
  foreign key (user_id, organisation_id) references public.memberships(user_id, organisation_id)
);

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id),
  notification_id uuid references public.notifications(id),
  user_id uuid references public.profiles(id),
  channel text not null default 'email' check (channel in ('email')),
  template text not null,
  to_email text not null,
  subject text not null,
  body_text text not null,
  status public.delivery_status not null default 'queued',
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index notification_deliveries_due_idx on public.notification_deliveries (next_attempt_at)
  where status in ('queued', 'failed');

-- -----------------------------------------------------------------------------
-- Retention
-- -----------------------------------------------------------------------------
create table public.retention_policies (
  organisation_id uuid not null references public.organisations(id),
  record_type text not null check (record_type in ('expenses_and_documents', 'audit_logs', 'notifications')),
  retain_years smallint not null check (retain_years between 1 and 30),
  notes text,
  updated_at timestamptz not null default now(),
  primary key (organisation_id, record_type)
);
