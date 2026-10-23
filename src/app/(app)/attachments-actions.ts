"use server";
// Language: TypeScript — remove a quote or contract. public.remove_attachment authorises the caller
// (requester while the request is editable; subscriptions.manage for contracts) and returns the
// storage path, which is then deleted with the service role.
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import { friendlyError } from "@/lib/errors";
import { UUID_RE, type ActionState } from "@/lib/actions";

export async function removeAttachment(id: string): Promise<ActionState> {
  if (!UUID_RE.test(id)) return { ok: false, error: "Invalid file" };
  const supabase = await createClient();
  const { data: path, error } = await supabase.rpc("remove_attachment", { p_id: id });
  if (error) return { ok: false, error: friendlyError(error) };
  await createAdminClient().storage.from(RECEIPTS_BUCKET).remove([path as string]);
  revalidatePath("/spending-requests");
  revalidatePath("/subscriptions");
  return { ok: true, message: "File removed" };
}
