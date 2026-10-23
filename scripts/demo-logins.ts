// Language: TypeScript (Node, run with tsx)
// LOCAL DEMO ONLY. Lists the fictional demo logins created by scripts/seed-demo.ts, or prints
// the current two-step verification code for one demo user (so testers don't need to add the
// demo accounts to an authenticator app).
//   npx tsx scripts/demo-logins.ts            → table of logins
//   npx tsx scripts/demo-logins.ts olivia     → current 6-digit code for olivia
import { existsSync, readFileSync } from "node:fs";
import { totp } from "./totp";

const FILE = "e2e/.state/credentials.json";
if (!existsSync(FILE)) {
  console.error("No demo data yet. Run ./scripts/local.sh demo first.");
  process.exit(1);
}
const data = JSON.parse(readFileSync(FILE, "utf8")) as {
  password: string;
  users: Record<string, { email: string; password: string; totp?: string }>;
};

const who = process.argv[2]?.toLowerCase();
if (who) {
  const u = data.users[who];
  if (!u) {
    console.error(`Unknown demo user "${who}". Try one of: ${Object.keys(data.users).join(", ")}`);
    process.exit(1);
  }
  if (!u.totp) {
    console.log(`${u.email} does not use two-step verification.`);
  } else {
    // Codes change every 30 seconds; show how long this one remains valid.
    const left = 30 - (Math.floor(Date.now() / 1000) % 30);
    console.log(`Code for ${u.email}: ${totp(u.totp)}  (valid for ${left} more seconds)`);
  }
} else {
  console.log(`\nDemo logins (password for all: ${data.password})\n`);
  for (const [key, u] of Object.entries(data.users)) {
    console.log(`  ${key.padEnd(10)} ${u.email.padEnd(32)} ${u.totp ? `needs a code: ./scripts/local.sh code ${key}` : ""}`);
  }
  console.log("\nSign in at http://localhost:3000/login. Sanqo platform console: sign in as 'platform', then open /platform.\n");
}
