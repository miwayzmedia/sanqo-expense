-- =============================================================================
-- Sanqo Expense — 0001 Foundation schema (multi-tenant)
-- Language: PostgreSQL
--
-- Conventions
--   * Money: BIGINT minor units of the stated currency. No floating point.
--   * Timestamps: timestamptz (UTC). Each organisation has an IANA timezone.
--   * Every tenant-owned row carries organisation_id; cross-row references use
--     composite foreign keys (id, organisation_id) so a row can never point at
--     another tenant's row.
--   * Authenticated users receive SELECT only (filtered by RLS). Every write
--     goes through a SECURITY DEFINER function that authorises the caller.
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- Private schema: helpers and internal tables. Never exposed through the API.
create schema if not exists app;

-- -----------------------------------------------------------------------------
-- Enumerated types
-- -----------------------------------------------------------------------------
create type public.membership_status as enum ('invited', 'active', 'suspended', 'deactivated');
create type public.organisation_status as enum ('active', 'suspended', 'closed');
create type public.subscription_status as enum
  ('trialing', 'active', 'past_due', 'unpaid', 'canceled', 'incomplete', 'incomplete_expired', 'paused');
create type public.entitlement_mode as enum ('grant', 'deny');

-- -----------------------------------------------------------------------------
-- Reference data (platform-wide)
-- -----------------------------------------------------------------------------
create table public.currencies (
  code char(3) primary key check (code ~ '^[A-Z]{3}$'),
  name text not null,
  minor_units smallint not null check (minor_units between 0 and 4),
  is_active boolean not null default true
);

-- Feature catalogue. Core features can never be switched off.
create table public.features (
  code text primary key check (code ~ '^[a-z_]{2,64}$'),
  name text not null,
  description text not null,
  is_core boolean not null default false,
  -- Global availability (Platform Super Admin kill-switch). Ignored for core features.
  platform_enabled boolean not null default true,
  -- Whether an entitled company has the feature switched on until it chooses otherwise.
  default_enabled boolean not null default true,
  sort_order integer not null default 100,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.plans (
  code text primary key check (code ~ '^[a-z0-9_]{2,40}$'),
  name text not null,
  description text,
  is_public boolean not null default true,
  is_active boolean not null default true,
  -- Display price (informational; Stripe is the source of truth for charges).
  display_price_minor bigint check (display_price_minor is null or display_price_minor >= 0),
  display_currency char(3) references public.currencies(code),
  billing_interval text check (billing_interval in ('month', 'year')),
  stripe_price_id text unique,
  -- {"max_members": 25, "ai_extractions_per_month": 200}; null value = unlimited
  limits jsonb not null default '{}'::jsonb,
  sort_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.plan_features (
  plan_code text not null references public.plans(code) on delete cascade,
  feature_code text not null references public.features(code) on delete cascade,
  primary key (plan_code, feature_code)
);

-- Platform-wide settings (single row).
create table public.platform_settings (
  id boolean primary key default true check (id),
  trial_days smallint not null default 14 check (trial_days between 0 and 90),
  trial_plan_code text not null default 'trial',
  past_due_grace_days smallint not null default 7 check (past_due_grace_days between 0 and 60),
  platform_admin_requires_mfa boolean not null default true,
  signups_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- People
-- -----------------------------------------------------------------------------
-- One row per authentication user (the person). Tenant-specific data lives on memberships.
create table public.profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  email text not null,
  full_name text not null default '' check (length(full_name) <= 160),
  active_organisation_id uuid,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_email_idx on public.profiles (lower(email));

create table public.platform_admins (
  user_id uuid primary key references public.profiles(id) on delete restrict,
  is_active boolean not null default true,
  granted_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Organisations (tenants)
-- -----------------------------------------------------------------------------
create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 200),
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,80}$'),
  industry text check (industry is null or length(industry) <= 60),
  country_code char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  status public.organisation_status not null default 'active',
  status_reason text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles
  add constraint profiles_active_org_fk foreign key (active_organisation_id)
  references public.organisations(id) on delete set null;

create table public.organisation_settings (
  organisation_id uuid primary key references public.organisations(id) on delete restrict,
  base_currency char(3) not null default 'GBP' references public.currencies(code),
  timezone text not null default 'Europe/London' check (length(timezone) between 3 and 64),
  locale text not null default 'en-GB' check (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  financial_year_start_month smallint not null default 4 check (financial_year_start_month between 1 and 12),
  financial_year_start_day smallint not null default 1 check (financial_year_start_day between 1 and 28),
  expense_reference_prefix text not null default 'EXP-' check (expense_reference_prefix ~ '^[A-Z0-9-]{1,12}$'),
  max_upload_mb smallint not null default 15 check (max_upload_mb between 1 and 50),
  mfa_required_for_privileged boolean not null default true,
  -- Receipt required for expenses at/above this base-currency amount (0 = always).
  receipt_required_over_minor bigint not null default 0 check (receipt_required_over_minor >= 0),
  duplicate_date_window_days smallint not null default 0 check (duplicate_date_window_days between 0 and 30),
  -- Expenses older than this (days) cannot be submitted; null = no limit.
  submission_window_days smallint check (submission_window_days is null or submission_window_days between 1 and 3650),
  allow_employee_fx_rates boolean not null default false,
  mileage_unit text not null default 'mile' check (mileage_unit in ('mile', 'km')),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id)
);

create table app.org_counters (
  organisation_id uuid primary key references public.organisations(id),
  expense_seq bigint not null default 0,
  batch_seq bigint not null default 0
);

-- Departments, cost centres and projects (company structure)
create table public.departments (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name text not null check (length(trim(name)) between 1 and 120),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, name),
  unique (id, organisation_id)
);

-- -----------------------------------------------------------------------------
-- Memberships, roles and permissions
-- -----------------------------------------------------------------------------
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id) on delete restrict,
  user_id uuid not null references public.profiles(id) on delete restrict,
  status public.membership_status not null default 'active',
  job_title text check (job_title is null or length(job_title) <= 120),
  department_id uuid,
  manager_user_id uuid,
  cost_centre_id uuid,
  employee_number text check (employee_number is null or length(employee_number) <= 40),
  invited_by uuid references public.profiles(id),
  joined_at timestamptz,
  status_changed_at timestamptz,
  status_changed_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, organisation_id),
  unique (id, organisation_id),
  foreign key (department_id, organisation_id) references public.departments(id, organisation_id),
  foreign key (manager_user_id, organisation_id) references public.memberships(user_id, organisation_id)
    deferrable initially deferred,
  check (manager_user_id is null or manager_user_id <> user_id)
);
create index memberships_org_status_idx on public.memberships (organisation_id, status);
create index memberships_manager_idx on public.memberships (organisation_id, manager_user_id);

create table public.cost_centres (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  code text not null check (code ~ '^[A-Za-z0-9._-]{1,30}$'),
  name text not null check (length(trim(name)) between 1 and 120),
  owner_user_id uuid,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organisation_id, code),
  unique (id, organisation_id),
  foreign key (owner_user_id, organisation_id) references public.memberships(user_id, organisation_id)
);

alter table public.memberships
  add constraint memberships_cost_centre_fk foreign key (cost_centre_id, organisation_id)
  references public.cost_centres(id, organisation_id);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  code text not null check (code ~ '^[A-Za-z0-9._-]{1,30}$'),
  name text not null check (length(trim(name)) between 1 and 160),
  client_name text check (client_name is null or length(client_name) <= 160),
  cost_centre_id uuid,
  is_billable boolean not null default false,
  is_active boolean not null default true,
  starts_on date,
  ends_on date,
  created_at timestamptz not null default now(),
  unique (organisation_id, code),
  unique (id, organisation_id),
  foreign key (cost_centre_id, organisation_id) references public.cost_centres(id, organisation_id),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);

create table public.permissions (
  code text primary key check (code ~ '^[a-z_]+\.[a-z_]+$'),
  description text not null,
  -- Optional module this permission belongs to (informational; enforcement is in functions).
  feature_code text references public.features(code)
);

-- organisation_id NULL = built-in system role available to every organisation.
create table public.roles (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid references public.organisations(id) on delete restrict,
  code text not null check (code ~ '^[a-z_]{2,64}$'),
  name text not null check (length(trim(name)) between 1 and 80),
  description text,
  is_privileged boolean not null default false,
  is_system boolean not null default false,
  -- Users may only grant roles below their own rank unless they hold members.manage_privileged.
  rank integer not null default 0 check (rank between 0 and 1000),
  created_at timestamptz not null default now(),
  unique nulls not distinct (organisation_id, code)
);

create table public.role_permissions (
  role_id uuid not null references public.roles(id) on delete cascade,
  permission_code text not null references public.permissions(code) on delete cascade,
  primary key (role_id, permission_code)
);

create table public.member_roles (
  organisation_id uuid not null,
  user_id uuid not null,
  role_id uuid not null references public.roles(id) on delete restrict,
  granted_by uuid references public.profiles(id),
  granted_at timestamptz not null default now(),
  primary key (organisation_id, user_id, role_id),
  foreign key (user_id, organisation_id) references public.memberships(user_id, organisation_id)
);
create index member_roles_user_idx on public.member_roles (user_id);

-- Invitations use our own single-use tokens so that people who already have a Sanqo login
-- (e.g. members of another company) can be invited too. Only the SHA-256 of the token is stored.
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  full_name text check (full_name is null or length(full_name) <= 160),
  role_codes text[] not null default array['employee'] check (cardinality(role_codes) between 1 and 10),
  department_id uuid,
  manager_user_id uuid,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  invited_by uuid not null references public.profiles(id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references public.profiles(id),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (department_id, organisation_id) references public.departments(id, organisation_id)
);
create unique index invitations_one_open on public.invitations (organisation_id, lower(email))
  where accepted_at is null and revoked_at is null;

-- -----------------------------------------------------------------------------
-- Feature entitlements and preferences
-- -----------------------------------------------------------------------------
create table public.organisation_entitlements (
  organisation_id uuid not null references public.organisations(id),
  feature_code text not null references public.features(code),
  mode public.entitlement_mode not null,
  reason text not null check (length(trim(reason)) between 3 and 500),
  expires_at timestamptz,
  set_by uuid not null references public.profiles(id),
  set_at timestamptz not null default now(),
  primary key (organisation_id, feature_code)
);

create table public.organisation_feature_settings (
  organisation_id uuid not null references public.organisations(id),
  feature_code text not null references public.features(code),
  enabled boolean not null,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (organisation_id, feature_code)
);

-- -----------------------------------------------------------------------------
-- Billing
-- -----------------------------------------------------------------------------
create table public.subscriptions (
  organisation_id uuid primary key references public.organisations(id),
  plan_code text not null references public.plans(code),
  status public.subscription_status not null default 'trialing',
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  past_due_since timestamptz,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  -- Set when a platform admin assigns a plan manually (e.g. partner/comped account).
  manual_override boolean not null default false,
  manual_note text,
  -- Ordering guard for out-of-order webhooks (Stripe event.created, seconds).
  last_stripe_event_at bigint,
  updated_at timestamptz not null default now()
);

-- Stripe webhook idempotency ledger. Event IDs are unique per Stripe account.
create table public.stripe_events (
  id text primary key check (id ~ '^evt_[A-Za-z0-9]+$'),
  type text not null,
  created_unix bigint not null,
  organisation_id uuid references public.organisations(id),
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'failed')),
  error text,
  attempts integer not null default 1,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

-- Monthly usage counters for plan limits (e.g. AI extractions).
create table public.usage_counters (
  organisation_id uuid not null references public.organisations(id),
  metric text not null check (metric ~ '^[a-z_]{2,40}$'),
  period_start date not null,
  used bigint not null default 0 check (used >= 0),
  primary key (organisation_id, metric, period_start)
);

-- -----------------------------------------------------------------------------
-- Audit (append-only, tamper-evident hash chain per organisation)
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  organisation_id uuid,
  actor_id uuid,
  -- Set when the actor is a Sanqo platform administrator acting on the tenant.
  actor_is_platform boolean not null default false,
  event text not null,
  entity_type text not null,
  entity_id text,
  reason text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now(),
  prev_hash text,
  row_hash text not null
);
create index audit_logs_org_created_idx on public.audit_logs (organisation_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity_type, entity_id);
create index audit_logs_actor_idx on public.audit_logs (actor_id);

create table public.platform_audit_events (
  id bigint generated always as identity primary key,
  actor_id uuid,
  event text not null,
  organisation_id uuid,
  target text,
  reason text,
  details jsonb,
  created_at timestamptz not null default now()
);
create index platform_audit_events_created_idx on public.platform_audit_events (created_at desc);
create index platform_audit_events_org_idx on public.platform_audit_events (organisation_id, created_at desc);

-- -----------------------------------------------------------------------------
-- Distributed rate limiting (shared by every application instance)
-- -----------------------------------------------------------------------------
create unlogged table app.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
