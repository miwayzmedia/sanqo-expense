// Language: TypeScript — company settings sections and who can see them
import type { Feature, Permission } from "@/lib/permissions";

export interface SettingsSection {
  href: string;
  label: string;
  description: string;
  anyOf: Permission[];
  feature?: Feature;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { href: "/settings/general", label: "Company", description: "Name, currency, time zone, financial year and rules", anyOf: ["org.manage_settings"] },
  { href: "/settings/members", label: "People", description: "Invite people, set managers, roles and access", anyOf: ["members.view", "members.invite", "members.manage"] },
  { href: "/settings/roles", label: "Roles & permissions", description: "What each role can do; custom roles", anyOf: ["members.manage", "roles.manage"] },
  { href: "/settings/structure", label: "Departments, cost centres & projects", description: "How spending is coded", anyOf: ["structure.manage"] },
  { href: "/settings/categories", label: "Categories", description: "Expense categories and GL codes", anyOf: ["catalog.manage"] },
  { href: "/settings/policies", label: "Policies", description: "Limits, receipt rules and justifications", anyOf: ["policies.manage"], feature: "expense_policies" },
  { href: "/settings/workflows", label: "Approval workflows", description: "Who approves what, in which order", anyOf: ["workflows.manage"] },
  { href: "/settings/spending", label: "Spending requests & renewals", description: "Pre-approval rules and renewal reminder timing", anyOf: ["org.manage_settings", "spend_requests.manage", "subscriptions.manage"] },
  { href: "/settings/mileage", label: "Mileage rates", description: "Rates per vehicle and distance thresholds", anyOf: ["mileage.manage_rates"], feature: "mileage" },
  { href: "/settings/currency", label: "Currency & exchange rates", description: "Recorded rates and conversion rules", anyOf: ["fx.manage_rates", "org.manage_settings"], feature: "multi_currency" },
  { href: "/settings/features", label: "Features", description: "Switch optional modules on or off", anyOf: ["org.manage_features"] },
  { href: "/settings/billing", label: "Plan & billing", description: "Subscription, invoices and payment details", anyOf: ["org.manage_billing"] },
  { href: "/settings/audit", label: "Audit trail", description: "Tamper-evident record of every change", anyOf: ["org.view_audit"] },
  { href: "/settings/data", label: "Data, privacy & email", description: "Exports, retention and email delivery", anyOf: ["org.export_data", "org.manage_retention", "org.manage_settings"] },
];

export function visibleSections(perms: ReadonlySet<string>, features: Readonly<Record<string, boolean>>): SettingsSection[] {
  // Feature-gated sections stay visible (read-only/historical) when the module is off, if the
  // user has the permission — the page explains the module is disabled.
  void features;
  return SETTINGS_SECTIONS.filter((s) => s.anyOf.some((p) => perms.has(p)));
}
