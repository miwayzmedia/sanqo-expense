"use client";
// Language: TypeScript (React) — accessible on/off switch for an optional module. Switching on
// happens immediately; switching off asks for confirmation and explains what changes.
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { setFeatureEnabled } from "./actions";

export function FeatureToggle({ code, name, on, disabled, offEffect, describedBy }: {
  code: string; name: string; on: boolean; disabled: boolean; offEffect: string; describedBy?: string;
}) {
  const [pending, start] = useTransition();
  const [confirmOff, setConfirmOff] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (enabled: boolean) => start(async () => {
    setError(null);
    const r = await setFeatureEnabled(code, enabled);
    if (!r.ok) {
      // Switching off: the dialog stays open and shows the error. Switching on: shown under the switch.
      setError(r.error ?? "Could not change the module");
      return;
    }
    toast.success(`${name} switched ${enabled ? "on" : "off"}`);
    setConfirmOff(false);
  });

  const onClick = () => {
    if (on) {
      setError(null);
      setConfirmOff(true);
    } else {
      apply(true);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" role="switch" aria-checked={on} aria-label={`${name}: ${on ? "on" : "off"}`} aria-describedby={describedBy}
        disabled={disabled || pending}
        onClick={onClick}
        className={cn(
          "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 border-transparent transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
          on ? "bg-brand" : "bg-muted-foreground/30",
        )}>
        <span className={cn("inline-flex h-6 w-6 items-center justify-center rounded-full bg-white shadow transition-transform", on ? "translate-x-5" : "translate-x-0")}>
          {pending && <Loader2 className="h-3.5 w-3.5 animate-spin text-brand" aria-hidden />}
        </span>
      </button>

      <Dialog open={confirmOff} onOpenChange={setConfirmOff}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch off {name}?</DialogTitle>
            <DialogDescription>{offEffect} Historical records stay visible, and you can switch it back on at any time.</DialogDescription>
          </DialogHeader>
          {error && <Alert variant="destructive">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <DialogClose asChild><Button variant="ghost">Keep it on</Button></DialogClose>
            <Button variant="destructive" onClick={() => apply(false)} disabled={pending}>
              {pending && <Loader2 className="animate-spin" />} Switch off
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {error && !confirmOff && <p role="alert" className="max-w-[16rem] text-right text-xs text-destructive">{error}</p>}
    </div>
  );
}
