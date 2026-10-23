// Language: TypeScript
// Distributed rate limiting. Counters live in PostgreSQL (public.rate_limit_hit, an atomic
// fixed-window upsert) so every application instance shares the same limits — no sticky
// sessions or Redis needed. If the database is unreachable we fail OPEN for reads of
// low-risk endpoints but the caller can choose to fail closed (`failClosed`).
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger, errorInfo } from "@/lib/logger";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export async function rateLimit(key: string, limit: number, windowSeconds: number, opts: { failClosed?: boolean } = {}):
  Promise<RateLimitResult> {
  try {
    const { data, error } = await createAdminClient().rpc("rate_limit_hit", {
      p_key: key, p_limit: limit, p_window_seconds: windowSeconds,
    } as never);
    if (error) throw error;
    const r = data as { allowed: boolean; retry_after: number };
    return { allowed: r.allowed, retryAfterSeconds: r.retry_after };
  } catch (e) {
    logger.warn("rate_limit_unavailable", { key: key.split(":")[0], ...errorInfo(e) });
    return { allowed: !opts.failClosed, retryAfterSeconds: opts.failClosed ? 60 : 0 };
  }
}

export const LIMITS = {
  signIn: { limit: 10, window: 15 * 60 },
  signUp: { limit: 5, window: 60 * 60 },
  passwordReset: { limit: 5, window: 60 * 60 },
  invitationLookup: { limit: 30, window: 10 * 60 },
  upload: { limit: 60, window: 10 * 60 },
  extract: { limit: 20, window: 10 * 60 },
  export: { limit: 30, window: 10 * 60 },
  invite: { limit: 50, window: 60 * 60 },
  billing: { limit: 20, window: 10 * 60 },
} as const;
