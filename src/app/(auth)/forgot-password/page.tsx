// Language: TypeScript (React) — request a password reset link
import Link from "next/link";
import { requestPasswordReset } from "@/app/(auth)/actions";
import { ActionForm, AuthCard, Field } from "@/components/auth-ui";

export const metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <AuthCard title="Reset your password" description="We will email you a secure link.">
      <ActionForm action={requestPasswordReset} submit="Send reset link" pending="Sending…">
        <Field id="email" label="Work email" type="email" autoComplete="email" required />
      </ActionForm>
      <p className="mt-5 text-center text-sm"><Link href="/login" className="font-medium text-brand hover:underline">Back to sign in</Link></p>
    </AuthCard>
  );
}
