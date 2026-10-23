// Language: TypeScript — shared helpers for Route Handlers
import "server-only";
import { NextResponse } from "next/server";
import { createClient, type ServerSupabase } from "@/lib/supabase/server";
import { isSameOrigin } from "@/lib/security/request";
import { friendlyError } from "@/lib/errors";

export function jsonError(message: string, status: number, headers: Record<string, string> = {}) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
}

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export interface RouteAuth {
  supabase: ServerSupabase;
  userId: string;
  aal: "aal1" | "aal2";
}

/** Authenticate a Route Handler request (and enforce same-origin for mutations). */
export async function authenticate(req: Request, opts: { mutation: boolean }): Promise<RouteAuth | NextResponse> {
  if (opts.mutation && !isSameOrigin(req)) return jsonError("Cross-site request blocked", 403);
  // Reads (exports, receipt downloads) are never triggered by another site either. Browsers send
  // Sec-Fetch-Site on every request; "none" is a typed URL/bookmark, which stays allowed.
  if (!opts.mutation && req.headers.get("sec-fetch-site") === "cross-site") return jsonError("Cross-site request blocked", 403);
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub as string | undefined;
  if (!userId) return jsonError("Please sign in again", 401);
  return { supabase, userId, aal: (data?.claims?.aal as "aal1" | "aal2" | undefined) ?? "aal1" };
}

export function dbError(err: unknown, status = 400) {
  return jsonError(friendlyError(err), status);
}

export function tooMany(retryAfter: number, message = "Too many requests. Please wait and try again.") {
  return jsonError(message, 429, { "Retry-After": String(Math.max(1, retryAfter)) });
}
