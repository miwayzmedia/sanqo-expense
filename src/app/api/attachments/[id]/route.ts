// Language: TypeScript
// Streams a quote or contract to a user who may see its record (decided by RLS on
// public.record_attachments). Storage stays private; never cached; images sandboxed.
import { authenticate, jsonError } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import type { AttachmentRow } from "@/lib/types";

export async function GET(req: Request, ctx: RouteContext<"/api/attachments/[id]">) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return jsonError("Not found", 404);
  const { data: doc } = await auth.supabase.from("record_attachments").select("*").eq("id", id).maybeSingle<AttachmentRow>();
  if (!doc) return jsonError("Not found", 404);
  const { data: blob, error } = await createAdminClient().storage.from(RECEIPTS_BUCKET).download(doc.storage_path);
  if (error || !blob) return jsonError("Not found", 404);
  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(blob.stream(), {
    headers: {
      "Content-Type": doc.mime_type,
      "Content-Length": String(doc.size_bytes),
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(doc.original_filename)}`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      ...(doc.mime_type === "application/pdf" ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'" }),
      "X-Frame-Options": "SAMEORIGIN",
    },
  });
}
