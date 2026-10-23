// Language: TypeScript
// Liveness/readiness probe for uptime monitoring. Reveals no configuration values.
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const started = Date.now();
  let database = "ok";
  try {
    const { error } = await createAdminClient().from("currencies").select("code", { head: true, count: "exact" }).limit(1);
    if (error) database = "error";
  } catch { database = "error"; }
  const ok = database === "ok";
  return Response.json({ status: ok ? "ok" : "degraded", database, latency_ms: Date.now() - started, time: new Date().toISOString(),
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "dev" }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
