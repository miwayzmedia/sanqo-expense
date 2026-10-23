// Language: TypeScript
// Map database/API errors to safe, user-friendly messages. Business-rule messages
// raised by our PostgreSQL functions (SQLSTATE P0001/P0002/42501) are written for
// end users and can be shown directly; anything else is replaced with a generic message.
import { logger, errorInfo } from "@/lib/logger";

export interface ActionResult<T = undefined> {
  ok: boolean;
  error?: string;
  data?: T;
}

interface PgLikeError {
  code?: string;
  message?: string;
}

const SAFE_CODES = new Set(["P0001", "P0002", "42501", "23505", "23514"]);

export function friendlyError(err: unknown, fallback = "Something went wrong. Please try again."): string {
  const e = (err ?? {}) as PgLikeError;
  if (e.code && SAFE_CODES.has(e.code) && e.message) {
    if (e.code === "23505") return "That record already exists.";
    if (e.code === "23514") return "Some values are not valid. Please check the form.";
    if (e.code === "42501" && /permission denied for/i.test(e.message)) return "You do not have permission to do that.";
    return e.message;
  }
  logger.error("unexpected_error", errorInfo(err));
  return fallback;
}

export function fail<T = undefined>(err: unknown, fallback?: string): ActionResult<T> {
  return { ok: false, error: friendlyError(err, fallback) };
}
