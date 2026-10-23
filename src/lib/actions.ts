// Language: TypeScript
// Helpers for Server Actions. Every mutation calls a SECURITY DEFINER database function
// as the signed-in user; the database authorises it. Errors are mapped to safe messages.
import "server-only";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { friendlyError } from "@/lib/errors";

export interface ActionState<T = unknown> {
  ok: boolean;
  error?: string;
  message?: string;
  data?: T;
  /** Incremented on every run so client components can react to repeated results */
  at?: number;
}

export const initialState: ActionState = { ok: false };

/** Call a database function as the current user. */
export async function callRpc<T = unknown>(fn: string, args: Record<string, unknown>, opts: {
  revalidate?: string[];
  success?: string;
} = {}): Promise<ActionState<T>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(fn, args as never);
  if (error) return { ok: false, error: friendlyError(error), at: Date.now() };
  for (const p of opts.revalidate ?? []) revalidatePath(p);
  return { ok: true, data: data as T, message: opts.success, at: Date.now() };
}

export function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
}

export function strOrNull(fd: FormData, key: string): string | null {
  const v = str(fd, key);
  return v === "" ? null : v;
}

export function bool(fd: FormData, key: string): boolean {
  const v = fd.get(key);
  return v === "on" || v === "true" || v === "1";
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
