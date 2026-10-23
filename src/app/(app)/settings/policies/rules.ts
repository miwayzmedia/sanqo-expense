// Language: TypeScript — plain-English labels and explanations for policy rule types and
// severities, shared by the policies page (server) and the policy editor (client).
import type { PolicyRuleType } from "@/lib/types";

export const RULES: Record<PolicyRuleType, { label: string; explain: string; input: "amount" | "days" | "category" }> = {
  max_amount: {
    label: "Spending limit per expense",
    explain: "Flags an expense whose amount (converted to your base currency) is over the limit.",
    input: "amount",
  },
  receipt_required_over: {
    label: "Receipt required from an amount",
    explain: "Expenses at or above this amount must have a receipt or invoice attached. Mileage claims are usually excluded by choosing “Standard expenses only”.",
    input: "amount",
  },
  max_age_days: {
    label: "Submission deadline",
    explain: "Expenses must be submitted within this many days of the date the money was spent.",
    input: "days",
  },
  justification_required_over: {
    label: "Justification required over an amount",
    explain: "Expenses over this amount need a written business justification from the employee.",
    input: "amount",
  },
  category_blocked: {
    label: "Restricted category",
    explain: "Any expense in the chosen category is flagged (Warn) or cannot be submitted (Block) — for example alcohol or personal items.",
    input: "category",
  },
};

export const RULE_ORDER: PolicyRuleType[] = ["max_amount", "receipt_required_over", "justification_required_over", "max_age_days", "category_blocked"];

export const SEVERITIES = {
  warn: { label: "Warn", explain: "The employee can still submit. The expense is flagged and approvers see why." },
  block: { label: "Block", explain: "The expense cannot be submitted until it complies." },
} as const;

export const EXPENSE_TYPE_LABELS: Record<string, string> = { "": "All expenses", standard: "Standard expenses only", mileage: "Mileage claims only" };
