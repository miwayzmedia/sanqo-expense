// Language: TypeScript
// Streams an original document to a user who may see its expense (decided by RLS on
// public.documents). Storage itself is private; the object is read with the service role
// only after that check. Responses are never cached and images are sandboxed.
import { authenticate, jsonError } from "@/lib/api";
import { createAdminClient, RECEIPTS_BUCKET } from "@/lib/supabase/admin";
import type { DocumentRow } from "@/lib/types";

export async function GET(req: Request, ctx: RouteContext<"/api/documents/[id]">) {
  const auth = await authenticate(req, { mutation: false });
  if (auth instanceof Response) return auth;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return jsonError("Not found", 404);
  const { data: doc } = await auth.supabase.from("documents").select("*").eq("id", id).maybeSingle<DocumentRow>();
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
