// Language: TypeScript
// Daily: trial-ending reminders and expiry notices (access state itself is computed live).
import { cronAuthorised } from "@/lib/cron";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(req: Request) {
  if (!cronAuthorised(req)) return new Response("Unauthorised", { status: 401 });
  const { data, error } = await createAdminClient().rpc("process_trials");
  if (error) return Response.json({ error: "failed" }, { status: 500 });
  return Response.json(data);
}
