// Language: TypeScript
// Row types mirroring supabase/migrations (2026-11 baseline). Amounts are integer minor units.

export type ExpenseStatus = "draft" | "submitted" | "changes_requested" | "approved" | "rejected" | "archived";
export type ReimbursementStatus = "not_applicable" | "unpaid" | "scheduled" | "paid";
export type ExpenseType = "standard" | "mileage";
export type PaidWith = "personal_funds" | "company_card" | "company_account";
export type DocumentKind = "receipt" | "invoice" | "mileage_evidence" | "other";
export type ApproverType = "manager" | "role" | "user" | "cost_centre_owner";
export type StepStatus = "waiting" | "open" | "approved" | "rejected" | "changes_requested" | "cancelled";
export type Decision = "approved" | "rejected" | "changes_requested";
export type BudgetScope = "organisation" | "department" | "cost_centre" | "project" | "category";
export type BudgetAction = "warn" | "block" | "extra_approval";
export type PolicyRuleType = "max_amount" | "receipt_required_over" | "max_age_days" | "justification_required_over" | "category_blocked";

export interface ReviewFlag {
  source: "core" | "policy" | "budget" | "currency" | "receipt" | "duplicate" | "spend_request";
  code: string;
  severity: "warn" | "block" | "info";
  message: string;
  [k: string]: unknown;
}

/** public.expense_register (security-invoker view) */
export interface ExpenseRow {
  id: string;
  organisation_id: string;
  reference: string;
  expense_type: ExpenseType;
  status: ExpenseStatus;
  reimbursement_status: ReimbursementStatus;
  employee_id: string;
  employee_name: string | null;
  employee_email: string | null;
  description: string;
  category_id: string | null;
  category_name: string | null;
  merchant_name: string | null;
  receipt_number: string | null;
  expense_date: string | null;
  currency: string;
  amount_minor: number | null;
  tax_minor: number | null;
  base_currency: string;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_source: string | null;
  base_amount_minor: number | null;
  paid_with: PaidWith;
  department_id: string | null;
  department_name: string | null;
  cost_centre_id: string | null;
  cost_centre_code: string | null;
  cost_centre_name: string | null;
  project_id: string | null;
  project_code: string | null;
  project_name: string | null;
  is_billable: boolean;
  flags: ReviewFlag[];
  flag_count: number;
  has_open_duplicate_flag: boolean;
  current_round: number;
  submitted_at: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  reimbursed_at: string | null;
  created_at: string;
  updated_at: string;
  document_count: number;
  comment_count: number;
  current_step_name: string | null;
}

export interface QueueRow extends ExpenseRow {
  step_id: string;
  step_name: string;
  step_order: number;
  opened_at: string;
  required_approvals: number;
  escalated: boolean;
  via_delegation: boolean;
}

export interface ExpenseRecord {
  id: string;
  organisation_id: string;
  employee_id: string;
  expense_type: ExpenseType;
  status: ExpenseStatus;
  description: string;
  category_id: string | null;
  merchant_name: string | null;
  receipt_number: string | null;
  expense_date: string | null;
  currency: string;
  amount_minor: number | null;
  tax_minor: number | null;
  base_currency: string;
  fx_rate: string | null;
  fx_source: string | null;
  base_amount_minor: number | null;
  paid_with: PaidWith;
  department_id: string | null;
  cost_centre_id: string | null;
  project_id: string | null;
  is_billable: boolean;
  justification: string | null;
  flags: ReviewFlag[];
  current_round: number;
  spend_request_id: string | null;
  vendor_subscription_id: string | null;
}

export interface DocumentRow {
  id: string;
  organisation_id: string;
  expense_id: string;
  uploaded_by: string;
  storage_bucket: string;
  storage_path: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  page_count: number | null;
  kind: DocumentKind;
  created_at: string;
}

export interface ApprovalStepRow {
  id: string;
  expense_id: string;
  round: number;
  step_order: number;
  name: string;
  source: "workflow" | "budget" | "default";
  approver_type: ApproverType;
  role_code: string | null;
  approver_user_id: string | null;
  required_approvals: number;
  eligible_user_ids: string[];
  escalated: boolean;
  status: StepStatus;
  opened_at: string | null;
  completed_at: string | null;
}

export interface DecisionRow {
  id: string;
  step_id: string;
  round: number;
  decided_by: string;
  on_behalf_of: string | null;
  decision: Decision;
  comment: string | null;
  decided_at: string;
}

export interface MileageDetails {
  expense_id: string;
  from_place: string;
  to_place: string;
  via: string | null;
  is_round_trip: boolean;
  distance: string;
  unit: "mile" | "km";
  vehicle_type: string;
  rate_id: string;
  calculation: { amount_minor: number; currency: string; rate_name: string; year_to_date_before: number;
                 tiers: Array<{ units: number | string; rate_minor: number | string }> };
  odometer_start: number | null;
  odometer_end: number | null;
}

export interface MileageRate {
  id: string;
  name: string;
  vehicle_type: string;
  unit: "mile" | "km";
  currency: string;
  rate_minor: string;
  threshold_units: string | null;
  rate_after_threshold_minor: string | null;
  valid_from: string;
  valid_to: string | null;
  is_active: boolean;
  notes: string | null;
}

export interface Option { id: string; name: string; code?: string | null; is_active?: boolean }

export interface MemberRow {
  id: string;
  organisation_id: string;
  user_id: string;
  status: "invited" | "active" | "suspended" | "deactivated";
  job_title: string | null;
  department_id: string | null;
  manager_user_id: string | null;
  cost_centre_id: string | null;
  employee_number: string | null;
  joined_at: string | null;
  profiles: { full_name: string; email: string } | null;
}

// -----------------------------------------------------------------------------
// Pre-spend requests (0011)
// -----------------------------------------------------------------------------
export type SpendRequestStatus = "draft" | "submitted" | "pending_approval" | "changes_requested" | "approved" | "rejected"
  | "withdrawn" | "partially_used" | "fully_used" | "expired";
export type SpendRequestPriority = "low" | "normal" | "high" | "urgent";

/** public.spend_request_register (security-invoker view) */
export interface SpendRequestRow {
  id: string;
  organisation_id: string;
  reference: string;
  status: SpendRequestStatus;
  priority: SpendRequestPriority;
  requester_id: string;
  requester_name: string | null;
  requester_email: string | null;
  title: string;
  justification: string;
  notes: string | null;
  currency: string;
  amount_minor: number | null;
  base_currency: string;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_source: string | null;
  base_amount_minor: number | null;
  approved_amount_minor: number | null;
  approved_base_minor: number | null;
  valid_until: string | null;
  category_id: string | null;
  category_name: string | null;
  department_id: string | null;
  department_name: string | null;
  cost_centre_id: string | null;
  cost_centre_code: string | null;
  cost_centre_name: string | null;
  project_id: string | null;
  project_code: string | null;
  project_name: string | null;
  merchant_name: string | null;
  expected_date: string | null;
  flags: ReviewFlag[];
  current_round: number;
  submitted_at: string | null;
  decided_at: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  withdrawn_at: string | null;
  expired_at: string | null;
  ended_reason: string | null;
  created_at: string;
  updated_at: string;
  consumed_minor: number | null;
  remaining_minor: number | null;
  outstanding_base_minor: number | null;
  linked_count: number | null;
  limit_minor: number | null;
  commitment_status: "open" | "released" | null;
  current_step_name: string | null;
}

export interface SpendRequestQueueRow extends SpendRequestRow {
  step_id: string;
  step_name: string;
  step_order: number;
  opened_at: string;
  required_approvals: number;
  escalated: boolean;
  via_delegation: boolean;
}

export interface RequestStepRow {
  id: string;
  request_id: string;
  round: number;
  step_order: number;
  name: string;
  source: "workflow" | "budget" | "default" | "threshold";
  approver_type: ApproverType;
  required_approvals: number;
  eligible_user_ids: string[];
  escalated: boolean;
  status: StepStatus;
  opened_at: string | null;
  completed_at: string | null;
}

export interface RequestDecisionRow {
  id: string;
  step_id: string;
  round: number;
  decided_by: string;
  on_behalf_of: string | null;
  decision: Decision;
  comment: string | null;
  decided_at: string;
}

export interface AttachmentRow {
  id: string;
  organisation_id: string;
  spend_request_id: string | null;
  vendor_subscription_id: string | null;
  uploaded_by: string;
  storage_path: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  kind: "quote" | "supporting" | "contract" | "invoice" | "other";
  created_at: string;
}

// -----------------------------------------------------------------------------
// Subscription & Renewal Manager (0012) — the company's own supplier subscriptions
// -----------------------------------------------------------------------------
export type VendorSubscriptionStatus = "active" | "trial" | "pending_cancellation" | "cancelled" | "expired" | "paused";
export type BillingFrequency = "weekly" | "monthly" | "quarterly" | "semi_annual" | "annual" | "custom";
export type IntervalUnit = "day" | "week" | "month" | "year";
export type RiskCode = "notice_passed" | "notice_soon" | "ending_soon" | "renewal_soon" | "no_owner";

/** public.vendor_subscription_register (security-invoker view) */
export interface VendorSubscriptionRow {
  id: string;
  organisation_id: string;
  name: string;
  supplier_name: string;
  supplier_normalised: string;
  description: string | null;
  category_id: string | null;
  category_name: string | null;
  currency: string;
  amount_minor: number;
  billing_frequency: BillingFrequency;
  interval_unit: IntervalUnit;
  interval_count: number;
  start_date: string;
  billing_anchor_date: string;
  next_payment_date: string | null;
  renewal_date: string | null;
  renewal_term_months: number | null;
  contract_end_date: string | null;
  notice_period_days: number;
  auto_renew: boolean;
  owner_user_id: string | null;
  owner_name: string | null;
  department_id: string | null;
  department_name: string | null;
  cost_centre_id: string | null;
  cost_centre_code: string | null;
  cost_centre_name: string | null;
  budget_id: string | null;
  budget_name: string | null;
  payment_method_note: string | null;
  notes: string | null;
  status: VendorSubscriptionStatus;
  trial_ends_on: string | null;
  cancellation_notice_date: string | null;
  cancellation_effective_date: string | null;
  supplier_cancellation_confirmed: boolean;
  supplier_cancellation_reference: string | null;
  status_changed_at: string | null;
  reminder_days: number[] | null;
  created_at: string;
  updated_at: string;
  annual_minor: number;
  monthly_minor: number;
  base_currency: string;
  annual_base_minor: number | null;
  monthly_base_minor: number | null;
  notice_deadline: string | null;
  risk_code: RiskCode | null;
  last_change_minor: number | null;
  last_change_pct: string | number | null;
  last_change_at: string | null;
}

export interface CalendarEvent {
  subscription_id: string;
  kind: "payment" | "renewal" | "notice_deadline" | "contract_end" | "cancellation_effective";
  event_date: string;
  amount_minor: number | null;
  currency: string;
  name: string;
  supplier_name: string;
  status: VendorSubscriptionStatus;
  owner_user_id: string | null;
  category_id: string | null;
}
