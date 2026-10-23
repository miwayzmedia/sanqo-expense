// Language: TypeScript (React) — public company sign-up (step 1: create a login)
import Link from "next/link";
import { signUp } from "@/app/(auth)/actions";
import { ActionForm, AuthCard, Field } from "@/components/auth-ui";
import { safeNext } from "@/lib/safe-redirect";

export const metadata = { title: "Create your account" };

export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const sp = await searchParams;
  const next = safeNext(sp.next, "");
  const invited = next.startsWith("/invite/");
  return (
    <AuthCard title={invited ? "Create your login" : "Start your free trial"}
      description={invited ? "Use the email address your invitation was sent to." : "14 days with every feature. No card needed. Set up your company in two minutes."}>
      <ActionForm action={signUp} submit="Create account" pending="Creating account…" hidden={{ next }}>
        <Field id="fullName" label="Your name" autoComplete="name" required />
        <Field id="email" label="Work email" type="email" autoComplete="email" required />
        <Field id="password" label="Password" type="password" autoComplete="new-password" required
          hint="At least 12 characters with upper and lower case letters and a number." />
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="terms" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" required />
          <span>I agree to the <Link href="/legal/terms" className="text-brand underline">terms</Link> and <Link href="/legal/privacy" className="text-brand underline">privacy notice</Link>.</span>
        </label>
      </ActionForm>
      <p className="mt-5 text-center text-sm text-muted-foreground">Already have an account? <Link href={`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="font-medium text-brand hover:underline">Sign in</Link></p>
    </AuthCard>
  );
}
