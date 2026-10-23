// Language: TypeScript
// Service-role Supabase client. SERVER ONLY — bypasses RLS. Used exclusively for:
//   * storage operations after the user-scoped checks in route handlers
//   * service-only database functions (document registration, AI records/quota,
//     billing webhooks, outbox worker, rate limiting, cron jobs)
// Every such function re-verifies the actor and organisation inside PostgreSQL.
import "server-only";
import { createClient } from "@supabase/supabase-js";
import { publicEnv } from "@/lib/env";
import { serverEnv } from "@/lib/server-env";

export const RECEIPTS_BUCKET = "receipts";

let client: ReturnType<typeof createClient> | null = null;

export function createAdminClient() {
  if (client) return client;
  const { NEXT_PUBLIC_SUPABASE_URL } = publicEnv();
  const { SUPABASE_SECRET_KEY } = serverEnv();
  client = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return client;
}
