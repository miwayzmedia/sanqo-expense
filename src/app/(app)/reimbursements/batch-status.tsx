// Language: TypeScript (React) — badge and row type for reimbursement batches (server-safe)
import { Badge } from "@/components/ui/card";

export type BatchStatus = "open" | "paid" | "cancelled";

/** public.reimbursement_batches */
export interface BatchRow {
  id: string;
  organisation_id: string;
  reference: string;
  status: BatchStatus;
  currency: string;
  total_minor: number;
  item_count: number;
  notes: string | null;
  created_by: string;
  created_at: string;
  exported_at: string | null;
  paid_on: string | null;
  payment_method: string | null;
  payment_reference: string | null;
  marked_paid_by: string | null;
  marked_paid_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

const LABELS: Record<BatchStatus, { label: string; variant: "warning" | "success" | "secondary" }> = {
  open: { label: "Open", variant: "warning" },
  paid: { label: "Paid (recorded)", variant: "success" },
  cancelled: { label: "Cancelled", variant: "secondary" },
};

export function BatchStatusBadge({ status }: { status: BatchStatus }) {
  const s = LABELS[status] ?? { label: status, variant: "secondary" as const };
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
