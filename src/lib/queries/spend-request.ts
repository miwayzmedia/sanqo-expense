// Language: TypeScript
// Loader for a single spending request (all under RLS: a request the viewer may not see is
// "not found"), with its approval timeline, comments, events, quotes and linked expenses.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { AttachmentRow, ExpenseRow, RequestDecisionRow, RequestStepRow, SpendRequestRow } from "@/lib/types";

export interface RequestEvent { id: string; event: string; detail: Record<string, unknown>; actor_id: string | null; created_at: string }

export async function loadSpendRequest(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await createClient();
  const [{ data: row }, { data: steps }, { data: decisions }, { data: comments }, { data: events }, { data: files }, { data: expenses }] =
    await Promise.all([
      supabase.from("spend_request_register").select("*").eq("id", id).maybeSingle(),
      supabase.from("spend_request_steps").select("*").eq("request_id", id).order("round").order("step_order"),
      supabase.from("spend_request_decisions").select("*").eq("request_id", id).order("decided_at"),
      supabase.from("spend_request_comments").select("id, author_id, body, created_at").eq("request_id", id).order("created_at"),
      supabase.from("spend_request_events").select("id, event, detail, actor_id, created_at").eq("request_id", id).order("created_at"),
      supabase.from("record_attachments").select("*").eq("spend_request_id", id).order("created_at"),
      // Linked expenses the viewer may open (RLS); totals come from the register's usage columns.
      supabase.from("expenses").select("id").eq("spend_request_id", id).neq("status", "archived"),
    ]);
  if (!row) return null;
  const linkedIds = ((expenses ?? []) as Array<{ id: string }>).map((e) => e.id);
  const { data: linked } = linkedIds.length
    ? await supabase.from("expense_register").select("*").in("id", linkedIds).order("created_at")
    : { data: [] };
  const ids = new Set<string>();
  ((decisions ?? []) as RequestDecisionRow[]).forEach((d) => { ids.add(d.decided_by); if (d.on_behalf_of) ids.add(d.on_behalf_of); });
  ((comments ?? []) as Array<{ author_id: string }>).forEach((c) => ids.add(c.author_id));
  ((steps ?? []) as RequestStepRow[]).forEach((s) => s.eligible_user_ids.forEach((u) => ids.add(u)));
  ((events ?? []) as RequestEvent[]).forEach((e) => { if (e.actor_id) ids.add(e.actor_id); });
  const { data: people } = ids.size ? await supabase.from("profiles").select("id, full_name, email").in("id", [...ids]) : { data: [] };
  const names = new Map<string, string>((people ?? []).map((p: { id: string; full_name: string; email: string }) => [p.id, p.full_name || p.email]));
  return {
    row: row as SpendRequestRow,
    steps: (steps ?? []) as RequestStepRow[],
    decisions: (decisions ?? []) as RequestDecisionRow[],
    comments: (comments ?? []) as Array<{ id: string; author_id: string; body: string; created_at: string }>,
    events: (events ?? []) as RequestEvent[],
    files: (files ?? []) as AttachmentRow[],
    expenses: (linked ?? []) as ExpenseRow[],
    names,
  };
}
