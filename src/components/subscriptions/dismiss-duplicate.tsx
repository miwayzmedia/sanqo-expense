"use client";
// Language: TypeScript (React) — mark a flagged pair as "not a duplicate" (nothing else changes)
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dismissDuplicate } from "@/app/(app)/subscriptions/actions";

export function DismissDuplicate({ a, b }: { a: string; b: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Not a duplicate</Button>;
  return (
    <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
      <Input aria-label="Why these are not duplicates" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why? (optional)" maxLength={500} className="h-9 sm:w-56" />
      <Button size="sm" disabled={pending} onClick={() => start(async () => {
        const r = await dismissDuplicate(a, b, note);
        if (!r.ok) { setError(r.error ?? "Could not save"); return; }
        toast.success(r.message ?? "Saved"); router.refresh();
      })}>Save</Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}
