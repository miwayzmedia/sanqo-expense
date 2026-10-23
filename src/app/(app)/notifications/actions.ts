"use server";
// Language: TypeScript
import { callRpc } from "@/lib/actions";

export async function markAllRead() {
  return callRpc("mark_notifications_read", { p_notification_id: null }, { revalidate: ["/notifications", "/dashboard"] });
}
