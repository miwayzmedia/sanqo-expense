// Language: TypeScript (React) — consistent labels and colours for statuses and flags
import { Badge } from "@/components/ui/card";
import type { ExpenseStatus, ReimbursementStatus, ReviewFlag, SpendRequestStatus, VendorSubscriptionStatus, RiskCode } from "@/lib/types";

const STATUS: Record<ExpenseStatus, { label: string; variant: "secondary" | "default" | "warning" | "success" | "danger" }> = {
  draft: { label: "Draft", variant: "secondary" },
  submitted: { label: "Awaiting approval", variant: "default" },
  changes_requested: { label: "Changes requested", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
  rejected: { label: "Rejected", variant: "danger" },
  archived: { label: "Discarded", variant: "secondary" },
};

export function statusLabel(s: ExpenseStatus) { return STATUS[s]?.label ?? s; }

export function StatusBadge({ status }: { status: ExpenseStatus }) {
  const s = STATUS[status] ?? { label: status, variant: "secondary" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

const REIMB: Record<ReimbursementStatus, { label: string; variant: "secondary" | "warning" | "default" | "success" }> = {
  not_applicable: { label: "Company paid", variant: "secondary" },
  unpaid: { label: "To reimburse", variant: "warning" },
  scheduled: { label: "In payment batch", variant: "default" },
  paid: { label: "Reimbursed", variant: "success" },
};

export function ReimbursementBadge({ status, approved }: { status: ReimbursementStatus; approved: boolean }) {
  if (!approved && status === "not_applicable") return null;
  const r = REIMB[status];
  return <Badge variant={r.variant}>{r.label}</Badge>;
}

export function FlagList({ flags, compact = false }: { flags: ReviewFlag[]; compact?: boolean }) {
  if (!flags?.length) return null;
  return (
    <ul className="space-y-1.5" aria-label="Review flags">
      {flags.map((f, i) => (
        <li key={`${f.code}-${i}`} className={compact ? "text-xs" : "text-sm"}>
          <Badge variant={f.severity === "block" ? "danger" : f.severity === "info" ? "default" : "warning"} className="mr-2">
            {f.source === "spend_request" ? "pre-approval" : f.source}</Badge>
          {f.message}
        </li>
      ))}
    </ul>
  );
}

type Tone = "secondary" | "default" | "warning" | "success" | "danger" | "orange" | "outline";

const REQUEST: Record<SpendRequestStatus, { label: string; variant: Tone }> = {
  draft: { label: "Draft", variant: "secondary" },
  submitted: { label: "Submitted", variant: "default" },
  pending_approval: { label: "Pending approval", variant: "default" },
  changes_requested: { label: "Changes requested", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
  rejected: { label: "Rejected", variant: "danger" },
  withdrawn: { label: "Withdrawn", variant: "secondary" },
  partially_used: { label: "Partially used", variant: "success" },
  fully_used: { label: "Fully used", variant: "outline" },
  expired: { label: "Expired", variant: "secondary" },
};

export function requestStatusLabel(s: SpendRequestStatus) { return REQUEST[s]?.label ?? s; }

export function RequestStatusBadge({ status }: { status: SpendRequestStatus }) {
  const s = REQUEST[status] ?? { label: status, variant: "secondary" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

const SUBSCRIPTION: Record<VendorSubscriptionStatus, { label: string; variant: Tone }> = {
  active: { label: "Active", variant: "success" },
  trial: { label: "Trial", variant: "default" },
  pending_cancellation: { label: "Pending cancellation", variant: "warning" },
  // Recorded in Sanqo: it does not mean the supplier has confirmed the cancellation.
  cancelled: { label: "Cancelled (recorded)", variant: "secondary" },
  expired: { label: "Expired", variant: "secondary" },
  paused: { label: "Paused", variant: "outline" },
};

export function subscriptionStatusLabel(s: VendorSubscriptionStatus) { return SUBSCRIPTION[s]?.label ?? s; }

export function SubscriptionStatusBadge({ status }: { status: VendorSubscriptionStatus }) {
  const s = SUBSCRIPTION[status] ?? { label: status, variant: "secondary" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}

export const RISK: Record<RiskCode, { label: string; variant: Tone; level: "high" | "medium" | "low" }> = {
  notice_passed: { label: "Notice deadline passed", variant: "danger", level: "high" },
  notice_soon: { label: "Notice deadline soon", variant: "orange", level: "high" },
  ending_soon: { label: "Contract ending soon", variant: "warning", level: "medium" },
  renewal_soon: { label: "Renews soon", variant: "warning", level: "medium" },
  no_owner: { label: "No owner", variant: "outline", level: "low" },
};

export function RiskBadge({ code }: { code: RiskCode | null }) {
  if (!code) return null;
  const r = RISK[code];
  return <Badge variant={r.variant}>{r.label}</Badge>;
}
