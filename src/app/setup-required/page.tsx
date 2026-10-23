// Language: TypeScript (React) — shown when the deployment has no Supabase configuration yet
import { Logo } from "@/components/brand";

export const metadata = { title: "Setup required" };

export default function SetupRequired() {
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 p-6">
      <Logo />
      <h1 className="text-2xl font-semibold text-brand-dark">This deployment is not configured yet</h1>
      <p className="text-sm text-muted-foreground">Set <code>NEXT_PUBLIC_SUPABASE_URL</code>, <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> and the server secrets described in <code>docs/DEPLOYMENT.md</code>, then redeploy.</p>
    </main>
  );
}
