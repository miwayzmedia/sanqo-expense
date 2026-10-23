// Language: TypeScript
// Option lists for forms and filters. All queries run as the user under RLS, so they only
// ever return the current organisation's data.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { MileageRate, Option } from "@/lib/types";

export interface FormOptions {
  categories: Option[];
  departments: Option[];
  costCentres: Option[];
  projects: Array<Option & { is_billable: boolean }>;
  currencies: Array<{ code: string; name: string }>;
  mileageRates: MileageRate[];
  people: Array<{ id: string; name: string }>;
}

export async function loadFormOptions(opts: { people?: boolean; inactive?: boolean } = {}): Promise<FormOptions> {
  const supabase = await createClient();
  const activeOnly = opts.inactive ? [true, false] : [true];
  const [cats, depts, ccs, projs, curs, rates, people] = await Promise.all([
    supabase.from("expense_categories").select("id, name, is_active").in("is_active", activeOnly).order("sort_order").order("name"),
    supabase.from("departments").select("id, name, is_active").in("is_active", activeOnly).order("name"),
    supabase.from("cost_centres").select("id, name, code, is_active").in("is_active", activeOnly).order("code"),
    supabase.from("projects").select("id, name, code, is_active, is_billable").in("is_active", activeOnly).order("code"),
    supabase.from("currencies").select("code, name").eq("is_active", true).order("code"),
    supabase.from("mileage_rates").select("*").eq("is_active", true).order("vehicle_type"),
    opts.people
      ? supabase.from("memberships").select("user_id, status, profiles!memberships_user_id_fkey(full_name, email)").eq("status", "active")
      : Promise.resolve({ data: [] as unknown[] }),
  ]);
  type P = { user_id: string; profiles: { full_name: string; email: string } | { full_name: string; email: string }[] | null };
  return {
    categories: (cats.data ?? []) as Option[],
    departments: (depts.data ?? []) as Option[],
    costCentres: (ccs.data ?? []) as Option[],
    projects: (projs.data ?? []) as FormOptions["projects"],
    currencies: (curs.data ?? []) as FormOptions["currencies"],
    mileageRates: (rates.data ?? []) as MileageRate[],
    people: ((people.data ?? []) as P[]).map((m) => {
      const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
      return { id: m.user_id, name: p?.full_name || p?.email || "Unknown" };
    }).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
