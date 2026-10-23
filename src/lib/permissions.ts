// Language: TypeScript
// Permission and feature codes (mirror public.permissions / public.features) and the
// navigation model. UI visibility is a convenience only — PostgreSQL re-checks every action.

export const PERMISSIONS = [
  "org.manage_settings", "org.manage_features", "org.manage_billing", "org.view_audit", "org.export_data",
  "org.manage_retention", "members.view", "members.invite", "members.manage", "members.manage_privileged",
  "roles.manage", "structure.manage", "catalog.manage", "expenses.create_own", "expenses.view_team",
  "expenses.view_all", "expenses.approve", "expenses.reopen", "duplicates.review", "policies.manage",
  "workflows.manage", "mileage.manage_rates", "fx.manage_rates", "reimbursements.manage", "budgets.view",
  "budgets.manage", "reports.view_team", "reports.view_all", "spend_requests.create_own", "spend_requests.view_all",
  "spend_requests.manage", "subscriptions.view", "subscriptions.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const FEATURES = [
  "expenses", "approvals", "audit", "security", "notifications_in_app", "reports_basic",
  "ai_receipt_scanning", "advanced_approvals", "expense_policies", "mileage", "multi_currency", "reimbursements",
  "budgets", "projects", "advanced_reports", "email_notifications", "custom_roles", "spend_requests", "subscriptions",
] as const;
export type Feature = (typeof FEATURES)[number];

export interface NavItem {
  href: string;
  label: string;
  short?: string;
  icon: string;
  /** Any one of these permissions shows the item; empty = every member */
  anyOf: Permission[];
  /** Hidden when this optional module is off */
  feature?: Feature;
  section: "main" | "finance" | "admin";
  /** Shown in the mobile bottom bar */
  mobile?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Home", short: "Home", icon: "Home", anyOf: [], section: "main", mobile: true },
  { href: "/expenses/new", label: "New expense", short: "New", icon: "PlusCircle", anyOf: ["expenses.create_own"], section: "main", mobile: true },
  { href: "/expenses", label: "My expenses", short: "Mine", icon: "Receipt", anyOf: ["expenses.create_own"], section: "main", mobile: true },
  { href: "/approvals", label: "Approvals", short: "Approve", icon: "CheckCircle2", anyOf: ["expenses.approve"], section: "main", mobile: true },
  { href: "/spending-requests", label: "Spending requests", icon: "HandCoins", anyOf: ["spend_requests.create_own", "spend_requests.view_all"], feature: "spend_requests", section: "main" },
  { href: "/team-expenses", label: "Team & company", icon: "Files", anyOf: ["expenses.view_all", "expenses.view_team"], section: "finance" },
  { href: "/reimbursements", label: "Reimbursements", icon: "Wallet", anyOf: ["reimbursements.manage"], feature: "reimbursements", section: "finance" },
  { href: "/budgets", label: "Budgets", icon: "PiggyBank", anyOf: ["budgets.view", "budgets.manage"], feature: "budgets", section: "finance" },
  { href: "/subscriptions", label: "Subscriptions & renewals", icon: "CalendarClock", anyOf: ["subscriptions.view", "subscriptions.manage"], feature: "subscriptions", section: "finance" },
  { href: "/reports", label: "Reports", icon: "BarChart3", anyOf: ["reports.view_all", "reports.view_team"], section: "finance" },
  { href: "/settings", label: "Company settings", icon: "Settings", section: "admin",
    anyOf: ["org.manage_settings", "members.view", "members.invite", "catalog.manage", "structure.manage", "policies.manage",
            "workflows.manage", "org.manage_billing", "org.view_audit", "org.manage_features", "mileage.manage_rates", "fx.manage_rates",
            "spend_requests.manage"] },
];

export function canSeeNav(item: NavItem, perms: ReadonlySet<string>, features: Readonly<Record<string, boolean>>): boolean {
  if (item.feature && !features[item.feature]) return false;
  return item.anyOf.length === 0 || item.anyOf.some((p) => perms.has(p));
}

export const ROLE_LABELS: Record<string, string> = {
  company_admin: "Company Admin",
  finance_admin: "Finance Admin",
  approver: "Manager / Approver",
  auditor: "Auditor",
  employee: "Employee",
};

/** Roles shown in invitation/role pickers, most junior first. */
export const SYSTEM_ROLES = ["employee", "approver", "auditor", "finance_admin", "company_admin"] as const;
