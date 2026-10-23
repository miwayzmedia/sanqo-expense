// Language: TypeScript
// Personal data export (subject access): the caller's profile, membership and own expenses in
// the current organisation, read under RLS as the caller. Audited.
import { authenticate, jsonError, tooMany } from "@/lib/api";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";

export async function GET(req: Request) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  const { supabase, userId } = auth;
  const rl = await rateLimit(`export:${userId}`, LIMITS.export.limit, LIMITS.export.window);
  if (!rl.allowed) return tooMany(rl.retryAfterSeconds);
  const [profile, memberships, expenses, comments, notifications] = await Promise.all([
    supabase.from("profiles").select("id, email, full_name, created_at, last_login_at").eq("id", userId).single(),
    supabase.from("memberships").select("organisation_id, status, job_title, joined_at, organisations(name)").eq("user_id", userId),
    supabase.from("expense_register").select("*").eq("employee_id", userId),
    supabase.from("expense_comments").select("expense_id, body, created_at").eq("author_id", userId),
    supabase.from("notifications").select("type, title, body, created_at, read_at").limit(1000),
  ]);
  if (profile.error) return jsonError("Could not export your data", 500);
  await supabase.rpc("log_export", { p_kind: "personal_data", p_details: { expenses: expenses.data?.length ?? 0 } });
  const body = JSON.stringify({
    exported_at: new Date().toISOString(),
    note: "Personal data held by Sanqo Expense for your current company. Amounts are in minor units (e.g. pence).",
    profile: profile.data, memberships: memberships.data, expenses: expenses.data, comments: comments.data, notifications: notifications.data,
  }, null, 2);
  return new Response(body, { headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="sanqo-expense-my-data-${new Date().toISOString().slice(0, 10)}.json"`,
    "Cache-Control": "private, no-store",
  } });
}
