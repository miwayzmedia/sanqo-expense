// Language: TypeScript (React) — set a new password after a reset link
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { updatePassword } from "@/app/(auth)/actions";
import { ActionForm, AuthCard, Field } from "@/components/auth-ui";
import { Logo } from "@/components/brand";

export const metadata = { title: "Choose a new password" };

export default async function UpdatePasswordPage() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/login?error=link_invalid");
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-cream p-4">
      <Logo />
      <div className="w-full max-w-md">
        <AuthCard title="Choose a new password">
          <ActionForm action={updatePassword} submit="Save password" pending="Saving…">
            <Field id="password" label="New password" type="password" autoComplete="new-password" required
              hint="At least 12 characters with upper and lower case letters and a number." />
            <Field id="confirm" label="Confirm password" type="password" autoComplete="new-password" required />
          </ActionForm>
        </AuthCard>
      </div>
    </main>
  );
}
