"use server";
// Language: TypeScript — Server Action to switch an optional module on or off for the company.
// public.set_feature_enabled re-checks org.manage_features, core status, platform availability,
// plan entitlement and (when switching on) the writable state.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { callRpc, type ActionState } from "@/lib/actions";
import { FEATURES } from "@/lib/permissions";

const schema = z.object({ feature: z.enum(FEATURES), enabled: z.boolean() });

export async function setFeatureEnabled(feature: string, enabled: boolean): Promise<ActionState> {
  const parsed = schema.safeParse({ feature, enabled });
  if (!parsed.success) return { ok: false, error: "Unknown feature", at: Date.now() };
  const r = await callRpc("set_feature_enabled", { p_feature: parsed.data.feature, p_enabled: parsed.data.enabled }, {
    success: parsed.data.enabled ? "Module switched on" : "Module switched off",
  });
  // Navigation and many pages depend on which modules are on, so refresh everything under the app layout.
  if (r.ok) revalidatePath("/", "layout");
  return r;
}
