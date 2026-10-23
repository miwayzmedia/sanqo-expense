// Language: TypeScript (React) — sign in
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { signIn } from "@/app/(auth)/actions";
import { ActionForm, AuthCard, Field } from "@/components/auth-ui";
import { Alert } from "@/components/ui/card";
import { safeNext } from "@/lib/safe-redirect";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const next = safeNext(sp.next, "");
  if (await getSession()) redirect(next || "/dashboard");
  return (
    <AuthCard title="Sign in" description="Welcome back to Sanqo Expense.">
      {sp.error === "link_invalid" && <Alert variant="warning" className="mb-4">That link has expired or was already used. Please sign in or request a new one.</Alert>}
      {sp.confirmed === "1" && <Alert variant="success" className="mb-4">Email confirmed. Please sign in.</Alert>}
      <ActionForm action={signIn} submit="Sign in" pending="Signing in…" hidden={{ next }}>
        <Field id="email" label="Work email" type="email" autoComplete="email" required />
        <Field id="password" label="Password" type="password" autoComplete="current-password" required />
      </ActionForm>
      <div className="mt-5 flex flex-col gap-2 text-center text-sm">
        <Link href="/forgot-password" className="font-medium text-brand hover:underline">Forgot your password?</Link>
        <p className="text-muted-foreground">New to Sanqo Expense? <Link href={`/signup${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-medium text-brand hover:underline">Create an account</Link></p>
      </div>
    </AuthCard>
  );
}
