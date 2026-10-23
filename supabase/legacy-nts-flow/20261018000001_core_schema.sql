-- =============================================================================
-- NTS Flow — 0001 Core schema
-- Language: PostgreSQL
--
-- Conventions
--   * All money is stored as BIGINT minor units (pence for GBP). No floats.
--   * All timestamps are timestamptz (stored in UTC); display is Europe/London.
--   * Every business row carries organisation_id for tenant isolation.
--   * Writes from the application go through SECURITY DEFINER functions
--     (see 0003). Authenticated users get SELECT only, filtered by RLS (0002).
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;

-- Private schema for helpers and internal tables. Not exposed by the API.
create schema if not exists app;

-- -----------------------------------------------------------------------------
-- Enumerated types
-- -----------------------------------------------------------------------------
create type public.user_status as enum ('invited', 'active', 'suspended', 'deactivated');
create type public.approval_status as enum
  ('draft', 'submitted', 'under_review', 'changes_requested', 'approved', 'rejected', 'archived');
create type public.payment_status as enum ('unpaid', 'partially_paid', 'paid', 'reconciled');
create type public.paid_by as enum ('employee', 'company');
create type public.payment_method as enum
  ('personal_card', 'company_card', 'cash', 'bank_transfer', 'direct_debit', 'cheque', 'other', 'unknown');
create type public.document_kind as enum ('receipt', 'invoice', 'other');
create type public.extraction_status as enum ('pending', 'succeeded', 'failed', 'unsupported');
create type public.approval_decision_type as enum
  ('under_review', 'approved', 'rejected', 'changes_requested');
create type public.duplicate_reason as enum
  ('same_document_hash', 'same_supplier_invoice_number', 'same_supplier_date_amount');
create type public.duplicate_review_status as enum ('open', 'confirmed_duplicate', 'not_duplicate');
create type public.vat_reclaim_status as enum
  ('not_assessed', 'reclaimable', 'partially_reclaimable', 'not_reclaimable');
create type public.assignment_scope as enum ('member', 'manager');
create type public.payee_type as enum ('employee', 'supplier');

-- -----------------------------------------------------------------------------
-- Organisations & reference structure
-- -----------------------------------------------------------------------------
create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 200),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,64}$'),
  created_at timestamptz not null default now()
);

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 120),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, name)
);

create table public.regions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete restrict,
  name text not null check (length(trim(name)) between 1 and 120),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, name),
  unique (id, organisation_id)
);

create table public.sites (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete restrict,
  region_id uuid,
  name text not null check (length(trim(name)) between 1 and 120),
  code text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, name),
  foreign key (region_id, organisation_id) references public.regions(id, organisation_id)
);

-- -----------------------------------------------------------------------------
-- People, roles and permissions
-- -----------------------------------------------------------------------------
create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  organisation_id uuid not null references public.organisations(id) on delete restrict,
  full_name text not null check (length(trim(full_name)) between 1 and 160),
  email text not null,
  job_title text,
  status public.user_status not null default 'invited',
  last_login_at timestamptz,
  invited_by uuid references public.user_profiles(id),
  suspended_at timestamptz,
  deactivated_at timestamptz,
  status_changed_by uuid references public.user_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organisation_id)
);
create unique index user_profiles_org_email_uq on public.user_profiles (organisation_id, lower(email));

create table public.permissions (
  code text primary key check (code ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null
);

-- organisation_id NULL = built-in system role available to every organisation.
create table public.roles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete restrict,
  code text not null check (code ~ '^[a-z_]{2,64}$'),
  name text not null,
  description text,
  -- Privileged roles require MFA (aal2) before their permissions apply.
  is_privileged boolean not null default false,
  is_system boolean not null default false,
  -- Higher rank = more powerful. Users may only grant roles below their own rank
  -- unless they hold users.manage_privileged.
  rank integer not null default 0,
  created_at timestamptz not null default now(),
  unique nulls not distinct (organisation_id, code)
);

create table public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_code text not null references public.permissions(code) on delete cascade,
  primary key (role_id, permission_code)
);

create table public.user_roles (
  user_id uuid not null,
  organisation_id uuid not null,
  role_id uuid not null references public.roles(id) on delete restrict,
  granted_by uuid references public.user_profiles(id),
  granted_at timestamptz not null default now(),
  primary key (user_id, role_id),
  foreign key (user_id, organisation_id) references public.user_profiles(id, organisation_id)
);
create index user_roles_org_idx on public.user_roles (organisation_id);

create table public.user_assignments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  user_id uuid not null,
  department_id uuid references public.departments(id),
  region_id uuid references public.regions(id),
  site_id uuid references public.sites(id),
  -- 'manager' scope grants Area Managers visibility of the region/site's expenses
  scope public.assignment_scope not null default 'member',
  created_at timestamptz not null default now(),
  created_by uuid references public.user_profiles(id),
  foreign key (user_id, organisation_id) references public.user_profiles(id, organisation_id),
  check (num_nonnulls(department_id, region_id, site_id) >= 1)
);
create index user_assignments_user_idx on public.user_assignments (user_id);
create index user_assignments_region_idx on public.user_assignments (region_id) where scope = 'manager';
create index user_assignments_site_idx on public.user_assignments (site_id) where scope = 'manager';

-- -----------------------------------------------------------------------------
-- Configuration
-- -----------------------------------------------------------------------------
create table public.application_settings (
  organisation_id uuid primary key references public.organisations(id),
  expense_reference_prefix text not null default 'NTS-EXP-' check (expense_reference_prefix ~ '^[A-Z0-9-]{1,20}$'),
  default_currency char(3) not null default 'GBP',
  display_timezone text not null default 'Europe/London',
  max_upload_mb integer not null default 15 check (max_upload_mb between 1 and 50),
  mfa_required_for_privileged boolean not null default true,
  require_approval_before_payment boolean not null default true,
  ai_extraction_enabled boolean not null default true,
  -- Start of the company's accounting/financial year (UK default 1 April).
  financial_year_start_month smallint not null default 4 check (financial_year_start_month between 1 and 12),
  financial_year_start_day smallint not null default 1 check (financial_year_start_day between 1 and 28),
  duplicate_date_window_days smallint not null default 0 check (duplicate_date_window_days between 0 and 30),
  -- Set to true by a Super Admin once the approval policy has been reviewed for production.
  approval_policy_confirmed boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.user_profiles(id)
);

-- Per-organisation counters (row-locked UPDATE ... RETURNING => concurrency-safe, gap-free)
create table app.org_counters (
  organisation_id uuid primary key references public.organisations(id),
  expense_seq bigint not null default 0
);

create table public.expense_categories (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 80),
  description text,
  sort_order integer not null default 100,
  is_active boolean not null default true,
  -- The "Other" category can never be deactivated or removed.
  is_other boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, name),
  unique (id, organisation_id)
);
create unique index expense_categories_one_other on public.expense_categories (organisation_id) where is_other;

-- Accounting/tax classification is deliberately separate from the employee-facing category.
create table public.accounting_classifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  code text not null check (length(trim(code)) between 1 and 40),
  name text not null,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, code)
);

-- Configurable approval policy. The rule matching an expense's gross amount decides
-- which roles may approve and how many distinct approvals are required.
create table public.approval_rules (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null,
  min_amount_minor bigint not null default 0 check (min_amount_minor >= 0),
  max_amount_minor bigint check (max_amount_minor is null or max_amount_minor > min_amount_minor),
  approver_role_codes text[] not null check (cardinality(approver_role_codes) >= 1),
  required_approvals smallint not null default 1 check (required_approvals between 1 and 5),
  is_active boolean not null default true,
  priority integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.retention_policies (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  record_type text not null check (record_type in ('expenses_and_documents', 'audit_logs', 'notifications')),
  -- Years counted from the end of the financial year in which the record was created.
  retain_years smallint not null check (retain_years between 1 and 30),
  notes text,
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (organisation_id, record_type)
);

-- -----------------------------------------------------------------------------
-- Suppliers
-- -----------------------------------------------------------------------------
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 200),
  normalised_name text generated always as (lower(regexp_replace(trim(name), '\s+', ' ', 'g'))) stored,
  address text,
  vat_number text,
  is_active boolean not null default true,
  created_by uuid references public.user_profiles(id),
  created_at timestamptz not null default now(),
  unique (organisation_id, normalised_name),
  unique (id, organisation_id)
);
create index suppliers_name_trgm on public.suppliers using gin (name extensions.gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- Expenses
-- -----------------------------------------------------------------------------
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  reference text not null,
  reference_number bigint not null,
  employee_id uuid not null,
  -- Original free-text description written by the employee. Never overwritten by AI.
  description text not null default '' check (length(description) <= 2000),
  category_id uuid,
  supplier_id uuid,
  supplier_name text check (supplier_name is null or length(supplier_name) <= 200),
  purchase_date date,
  currency char(3) not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint check (amount_minor is null or amount_minor > 0),
  net_minor bigint check (net_minor is null or net_minor >= 0),
  vat_minor bigint check (vat_minor is null or vat_minor >= 0),
  vat_rate numeric(5,2) check (vat_rate is null or (vat_rate >= 0 and vat_rate <= 100)),
  payment_method public.payment_method not null default 'unknown',
  paid_by public.paid_by,
  department_id uuid references public.departments(id),
  region_id uuid references public.regions(id),
  site_id uuid references public.sites(id),
  status public.approval_status not null default 'draft',
  payment_status public.payment_status not null default 'unpaid',
  amount_paid_minor bigint not null default 0 check (amount_paid_minor >= 0),
  accounting_classification_id uuid references public.accounting_classifications(id),
  vat_reclaim_status public.vat_reclaim_status not null default 'not_assessed',
  finance_notes text,
  has_open_duplicate_flag boolean not null default false,
  employee_confirmed_at timestamptz,
  submitted_at timestamptz,
  decided_at timestamptz,
  -- Set when the expense reaches final approval / rejection (kept after archiving)
  approved_at timestamptz,
  rejected_at timestamptz,
  reconciled_at timestamptz,
  archived_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organisation_id, reference),
  unique (organisation_id, reference_number),
  unique (id, organisation_id),
  foreign key (employee_id, organisation_id) references public.user_profiles(id, organisation_id),
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id),
  foreign key (supplier_id, organisation_id) references public.suppliers(id, organisation_id),
  check (vat_minor is null or amount_minor is null or vat_minor <= amount_minor),
  check (net_minor is null or amount_minor is null or net_minor <= amount_minor),
  check (amount_paid_minor <= coalesce(amount_minor, 0))
);
create index expenses_org_status_idx on public.expenses (organisation_id, status);
create index expenses_employee_idx on public.expenses (employee_id, created_at desc);
create index expenses_purchase_date_idx on public.expenses (organisation_id, purchase_date);
create index expenses_category_idx on public.expenses (category_id);
create index expenses_supplier_idx on public.expenses (supplier_id);
create index expenses_site_idx on public.expenses (site_id);
create index expenses_region_idx on public.expenses (region_id);
create index expenses_desc_trgm on public.expenses using gin (description extensions.gin_trgm_ops);
create index expenses_supplier_name_trgm on public.expenses using gin (supplier_name extensions.gin_trgm_ops);
create index expenses_dupe_lookup on public.expenses (organisation_id, supplier_id, purchase_date, amount_minor);

-- Optional breakdown of an expense/invoice. Line items never create separate
-- financial transactions: reports always total the expense header.
create table public.expense_line_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  position smallint not null default 1,
  description text not null check (length(description) between 1 and 500),
  quantity numeric(12,3),
  net_minor bigint check (net_minor is null or net_minor >= 0),
  vat_minor bigint check (vat_minor is null or vat_minor >= 0),
  gross_minor bigint check (gross_minor is null or gross_minor >= 0),
  category_id uuid,
  accounting_classification_id uuid references public.accounting_classifications(id),
  created_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id) on delete cascade,
  foreign key (category_id, organisation_id) references public.expense_categories(id, organisation_id)
);
create index expense_line_items_expense_idx on public.expense_line_items (expense_id);

-- Supplier invoice details (one invoice per expense record; line items above).
create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null unique,
  supplier_id uuid,
  invoice_number text check (invoice_number is null or length(invoice_number) <= 100),
  normalised_invoice_number text generated always as
    (nullif(upper(regexp_replace(coalesce(invoice_number, ''), '[^A-Za-z0-9]', '', 'g')), '')) stored,
  issue_date date,
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id) on delete cascade,
  foreign key (supplier_id, organisation_id) references public.suppliers(id, organisation_id),
  check (due_date is null or issue_date is null or due_date >= issue_date)
);
create index invoices_number_idx on public.invoices (organisation_id, supplier_id, normalised_invoice_number);
create index invoices_due_idx on public.invoices (organisation_id, due_date);

-- -----------------------------------------------------------------------------
-- Documents (original evidence — immutable once registered)
-- -----------------------------------------------------------------------------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  uploaded_by uuid not null,
  storage_bucket text not null default 'documents',
  storage_path text not null unique,
  original_filename text not null check (length(original_filename) between 1 and 255),
  mime_type text not null check (mime_type in
    ('image/jpeg', 'image/png', 'image/heic', 'image/heif', 'application/pdf')),
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  page_count integer check (page_count is null or page_count > 0),
  kind public.document_kind not null default 'receipt',
  created_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  check (storage_path like organisation_id::text || '/' || expense_id::text || '/%')
);
create index documents_expense_idx on public.documents (expense_id);
create index documents_hash_idx on public.documents (organisation_id, sha256);

create table public.document_extractions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  document_id uuid not null references public.documents(id),
  expense_id uuid not null,
  status public.extraction_status not null default 'pending',
  provider text not null,
  model text,
  -- Schema-validated JSON; null/uncertain fields are kept as null + flagged.
  result jsonb,
  error_message text,
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  applied_at timestamptz,
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create index document_extractions_doc_idx on public.document_extractions (document_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Duplicate detection
-- -----------------------------------------------------------------------------
create table public.duplicate_flags (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  matched_expense_id uuid not null,
  reason public.duplicate_reason not null,
  status public.duplicate_review_status not null default 'open',
  reviewed_by uuid references public.user_profiles(id),
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  unique (expense_id, matched_expense_id, reason),
  check (expense_id <> matched_expense_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  foreign key (matched_expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create index duplicate_flags_open_idx on public.duplicate_flags (organisation_id) where status = 'open';

-- -----------------------------------------------------------------------------
-- Approvals
-- -----------------------------------------------------------------------------
create table public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  round smallint not null default 1,
  rule_id uuid references public.approval_rules(id),
  required_approvals smallint not null default 1,
  approver_role_codes text[] not null,
  assigned_to uuid references public.user_profiles(id),
  is_open boolean not null default true,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (expense_id, round),
  unique (id, organisation_id),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id)
);
create unique index approval_requests_one_open on public.approval_requests (expense_id) where is_open;

create table public.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  approval_request_id uuid not null,
  expense_id uuid not null,
  decided_by uuid not null references public.user_profiles(id),
  decision public.approval_decision_type not null,
  comment text check (comment is null or length(comment) <= 2000),
  decided_at timestamptz not null default now(),
  foreign key (approval_request_id, organisation_id) references public.approval_requests(id, organisation_id),
  check (decision not in ('rejected', 'changes_requested') or length(trim(coalesce(comment, ''))) > 0)
);
create index approval_decisions_expense_idx on public.approval_decisions (expense_id, decided_at);

-- -----------------------------------------------------------------------------
-- Payments (append-only; corrections are reversal entries)
-- -----------------------------------------------------------------------------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null,
  expense_id uuid not null,
  -- Positive for a payment, negative for a reversal.
  amount_minor bigint not null check (amount_minor <> 0),
  currency char(3) not null default 'GBP',
  paid_on date not null,
  method public.payment_method not null,
  payee public.payee_type not null,
  reference text check (reference is null or length(reference) <= 120),
  notes text check (notes is null or length(notes) <= 1000),
  reverses_payment_id uuid unique references public.payments(id),
  recorded_by uuid not null references public.user_profiles(id),
  created_at timestamptz not null default now(),
  foreign key (expense_id, organisation_id) references public.expenses(id, organisation_id),
  check ((amount_minor < 0) = (reverses_payment_id is not null))
);
create index payments_expense_idx on public.payments (expense_id);
create index payments_paid_on_idx on public.payments (organisation_id, paid_on);

-- -----------------------------------------------------------------------------
-- Notifications & audit
-- -----------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  user_id uuid not null references public.user_profiles(id),
  type text not null,
  title text not null,
  body text,
  expense_id uuid references public.expenses(id),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

create table public.audit_logs (
  id bigint generated always as identity primary key,
  organisation_id uuid,
  actor_id uuid,
  event text not null,
  entity_type text not null,
  entity_id text,
  reason text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_org_created_idx on public.audit_logs (organisation_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);
create index audit_logs_actor_idx on public.audit_logs (actor_id);
