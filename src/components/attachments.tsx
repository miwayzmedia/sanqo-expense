"use client";
// Language: TypeScript (React) — attachments panel for spending requests (quotes) and
// subscriptions (contracts). Files go straight to private storage via a one-time signed URL;
// the server validates the bytes before the file is registered. Removal is authorised in SQL.
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FileText, Loader2, Trash2, Upload } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import type { AttachmentRow } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/card";
import { removeAttachment } from "@/app/(app)/attachments-actions";

const KIND_LABEL: Record<AttachmentRow["kind"], string> = {
  quote: "Quotation", supporting: "Supporting document", contract: "Contract", invoice: "Invoice", other: "Other",
};

export function AttachmentsPanel({ recordType, recordId, initial, canUpload, canRemove, maxUploadMb, kind, emptyText }: {
  recordType: "spend_request" | "vendor_subscription";
  recordId: string;
  initial: AttachmentRow[];
  canUpload: boolean;
  canRemove: boolean;
  maxUploadMb: number;
  kind: AttachmentRow["kind"];
  emptyText: string;
}) {
  const router = useRouter();
  const [files, setFiles] = useState<AttachmentRow[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  async function upload(file: File) {
    setError(null);
    if (file.size > maxUploadMb * 1024 * 1024) { setError(`The file is too large (maximum ${maxUploadMb} MB).`); return; }
    setBusy(true);
    try {
      const prep = await fetch("/api/attachments/upload-url", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordType, recordId, filename: file.name, mimeType: file.type, size: file.size }) });
      const p = await prep.json();
      if (!prep.ok) throw new Error(p.error ?? "Upload not allowed");
      const { error: upErr } = await createClient().storage.from("receipts").uploadToSignedUrl(p.path, p.token, file, { contentType: p.mimeType });
      if (upErr) throw new Error("The upload did not complete. Please try again.");
      const fin = await fetch("/api/attachments/finalise", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recordType, recordId, path: p.path, filename: file.name, mimeType: p.mimeType, kind }) });
      const f = await fin.json();
      if (!fin.ok) throw new Error(f.error ?? "The file was rejected");
      setFiles((list) => [...list, f.attachment as AttachmentRow]);
      toast.success(`${KIND_LABEL[kind]} attached`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  function remove(id: string) {
    if (!confirm("Remove this file? This cannot be undone.")) return;
    start(async () => {
      const r = await removeAttachment(id);
      if (!r.ok) { setError(r.error ?? "Could not remove the file"); return; }
      setFiles((list) => list.filter((x) => x.id !== id));
      toast.success("File removed");
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      {files.length === 0 ? <p className="text-sm text-muted-foreground">{emptyText}</p> : (
        <ul className="space-y-2">
          {files.map((d) => (
            <li key={d.id} className="flex items-center gap-3 rounded-lg border bg-cream px-3 py-2 text-sm">
              <FileText className="h-4 w-4 shrink-0 text-brand" aria-hidden />
              <a href={`/api/attachments/${d.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate font-medium hover:underline">{d.original_filename}</a>
              <span className="hidden text-xs text-muted-foreground sm:inline">{KIND_LABEL[d.kind]} · {Math.ceil(d.size_bytes / 1024)} KB</span>
              <a href={`/api/attachments/${d.id}?download=1`} className="text-xs font-medium text-brand hover:underline">Download</a>
              {canRemove && (
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-destructive" disabled={pending}
                  onClick={() => remove(d.id)} aria-label={`Remove ${d.original_filename}`}><Trash2 /></Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <Alert variant="destructive">{error}</Alert>}
      {canUpload && (
        <>
          <input ref={input} type="file" className="sr-only" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf"
            aria-label={`Upload a ${KIND_LABEL[kind].toLowerCase()}`} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
          <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Upload />} {busy ? "Uploading…" : `Attach ${KIND_LABEL[kind].toLowerCase()}`}
          </Button>
          <p className="text-xs text-muted-foreground">PDF or photo, up to {maxUploadMb} MB. Files are stored privately.</p>
        </>
      )}
    </div>
  );
}
