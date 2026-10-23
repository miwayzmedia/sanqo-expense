// Language: TypeScript (React) — shown when the user's memberships are suspended or the company is suspended
import Link from "next/link";
import { getSession } from "@/lib/auth/session";
import { Logo } from "@/components/brand";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Access paused" };

export default async function InactivePage() {
  const session = await getSession();
  const orgs = session?.organisations ?? [];
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-cream p-6 text-center">
      <Logo />
      <h1 className="text-2xl font-semibold text-brand-dark">Access paused</h1>
      <div className="max-w-md space-y-2 text-sm text-muted-foreground">
        {orgs.length === 0 ? <p>Your account is not an active member of any company.</p> : orgs.map((o) => (
          <p key={o.id}><strong className="text-foreground">{o.name}</strong>: {o.status !== "active"
            ? "this workspace is suspended. Please contact Sanqo support or your company administrator."
            : "your access has been suspended by a company administrator."}</p>
        ))}
        <p>Your records are kept safely. Nothing has been deleted.</p>
      </div>
      <div className="flex gap-3">
        <Button asChild variant="outline"><Link href="/onboarding">Create a company</Link></Button>
        <form action="/auth/signout" method="post"><Button type="submit">Sign out</Button></form>
      </div>
    </main>
  );
}
