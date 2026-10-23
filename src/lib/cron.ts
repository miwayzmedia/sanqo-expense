// Language: TypeScript
// Scheduled-job authentication. Vercel Cron sends "Authorization: Bearer $CRON_SECRET";
// any other scheduler must do the same. Constant-time comparison.
import "server-only";
import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/server-env";

export function cronAuthorised(req: Request): boolean {
  const secret = serverEnv().CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
