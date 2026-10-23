// Language: TypeScript
// Request helpers for Route Handlers: client IP for rate limiting and an Origin
// check that blocks cross-site (CSRF) requests to state-changing endpoints.
// (Server Actions already compare Origin and Host automatically.)
import "server-only";
import { headers } from "next/headers";

export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown").slice(0, 64);
}

/** True when the request's Origin (or Referer) matches the Host it was sent to. */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
