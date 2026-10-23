// Language: TypeScript (React) — two-step verification (TOTP) for privileged roles
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { MfaForm } from "./mfa-form";
import { Logo } from "@/components/brand";
import { safeNext } from "@/lib/safe-redirect";

export const metadata = { title: "Two-step verification" };

export default async function MfaPage({ searchParams }: PageProps<"/auth/mfa">) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/login");
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-cream p-4">
      <Logo />
      <div className="w-full max-w-md"><MfaForm email={String(data.claims.email ?? "")} next={next} /></div>
    </main>
  );
}
