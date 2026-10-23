"use server";
// Language: TypeScript — Server Action that re-computes the organisation's audit hash chain in
// PostgreSQL (public.verify_audit_chain, which checks org.view_audit itself).
import { callRpc, type ActionState } from "@/lib/actions";

export interface ChainResult { intact: boolean; first_broken_id: number | null; entries: number }

export async function verifyAuditChain(): Promise<ActionState<ChainResult>> {
  const r = await callRpc<ChainResult>("verify_audit_chain", {});
  if (!r.ok || !r.data) return { ok: false, error: r.error ?? "Could not verify the audit trail", at: Date.now() };
  return { ok: true, data: { intact: Boolean(r.data.intact), first_broken_id: r.data.first_broken_id ?? null, entries: Number(r.data.entries ?? 0) }, at: Date.now() };
}
