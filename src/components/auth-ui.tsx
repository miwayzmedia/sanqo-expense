"use client";
// Language: TypeScript (React) — shared form building blocks for authentication pages
import { useActionState } from "react";
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { SubmitButton } from "@/components/submit-button";
import type { FormState } from "@/app/(auth)/actions";

export function AuthCard({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="rounded-2xl shadow-md">
      <CardHeader className="pb-2">
        <CardTitle className="text-2xl text-brand-dark">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function Field({ id, label, hint, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} name={props.name ?? id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function ActionForm({ action, submit, pending, children, hidden }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  submit: string;
  pending?: string;
  hidden?: Record<string, string>;
  children?: React.ReactNode;
}) {
  const [state, formAction] = useActionState(action, {} as FormState);
  return (
    <form action={formAction} className="space-y-4" noValidate>
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {state.error && <Alert variant="destructive">{state.error}</Alert>}
      {state.message && <Alert variant="success" role="status">{state.message}</Alert>}
      <SubmitButton className="w-full" size="lg" pendingText={pending ?? "Please wait…"}>{submit}</SubmitButton>
    </form>
  );
}
