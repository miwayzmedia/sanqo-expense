// Language: TypeScript (React) — create a company workspace (after email verification)
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/session";
import { AuthCard } from "@/components/auth-ui";
import { Alert } from "@/components/ui/card";
import { OnboardingForm } from "./form";

export const metadata = { title: "Set up your company" };

export default async function OnboardingPage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login?next=/onboarding");
  const session = await getSession();
  const { data: currencies } = await supabase.from("currencies").select("code, name").eq("is_active", true).order("code");
  const verified = Boolean(auth.user.email_confirmed_at);
  return (
    <AuthCard title="Set up your company" description="This creates a private, secure workspace for your company. You will be its Company Admin.">
      {!verified && <Alert variant="warning" className="mb-4">Please confirm your email address first, then reload this page.</Alert>}
      {session && session.organisations.length > 0 && (
        <Alert variant="info" className="mb-4">
          You already belong to {session.organisations.map((o) => o.name).join(", ")}.{" "}
          <Link href="/dashboard" className="font-medium underline">Go to your dashboard</Link> or create another company below.
        </Alert>
      )}
      <OnboardingForm currencies={(currencies ?? []) as Array<{ code: string; name: string }>} disabled={!verified} />
    </AuthCard>
  );
}
