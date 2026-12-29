// Language: TypeScript (Node, run with tsx)
// One-time: make an existing Sanqo account the first Platform Super Admin.
// The person must first sign up normally (and confirm their email). Further platform
// admins are added from the platform console. Refuses if an active platform admin exists.
//   npx tsx --env-file=.env.local scripts/bootstrap-platform-admin.ts --email you@sanqo.com
import { createClient } from "@supabase/supabase-js";

const i = process.argv.indexOf("--email");
const email = i > 0 ? process.argv[i + 1] : undefined;
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error("Usage: scripts/bootstrap-platform-admin.ts --email you@example.com");
  process.exit(1);
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY are required"); process.exit(1); }

const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const { data, error } = await admin.rpc("bootstrap_platform_admin", { p_email: email });
if (error) { console.error(`Failed: ${error.message}`); process.exit(1); }
console.log(`Platform admin created for ${email} (user ${data}). Sign in and set up two-step verification at /platform.`);
