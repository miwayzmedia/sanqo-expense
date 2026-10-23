// Language: TypeScript (React) — invitation landing and acceptance
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { acceptInvitation } from "@/app/(auth)/actions";
import { ActionForm, AuthCard } from "@/components/auth-ui";
import { Alert } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand";
import { LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";

export const metadata = { title: "Join your team", robots: { index: false } };

interface InvitationInfo { organisation_name: string; email: string; inviter_name: string | null; expired: boolean; usable: boolean }

export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const valid = /^[a-f0-9]{64}$/.test(token);
  const limited = !(await rateLimit(`invite-lookup:${await clientIp()}`, LIMITS.invitationLookup.limit, LIMITS.invitationLookup.window)).allowed;
  const supabase = await createClient();
  const info = valid && !limited ? ((await supabase.rpc("get_invitation", { p_token: token })).data as InvitationInfo | null) : null;
  const { data: claims } = await supabase.auth.getClaims();
  const email = (claims?.claims?.email as string | undefined)?.toLowerCase();
  const next = `/invite/${token}`;

  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-cream p-4">
      <Logo />
      <div className="w-full max-w-md">
        {!info || !info.usable ? (
          <AuthCard title="Invitation unavailable">
            <Alert variant="warning">{limited ? "Too many attempts. Please try again later." : info?.expired
              ? "This invitation has expired. Ask your administrator to send a new one."
              : "This invitation link is not valid or has already been used."}</Alert>
            <Button asChild variant="outline" className="mt-4 w-full"><Link href="/login">Go to sign in</Link></Button>
          </AuthCard>
        ) : (
          <AuthCard title={`Join ${info.organisation_name}`}
            description={`${info.inviter_name || "An administrator"} invited ${info.email} to Sanqo Expense.`}>
            {!email ? (
              <div className="space-y-3">
                <Button asChild size="lg" className="w-full"><Link href={`/signup?next=${encodeURIComponent(next)}`}>Create your login</Link></Button>
                <Button asChild size="lg" variant="outline" className="w-full"><Link href={`/login?next=${encodeURIComponent(next)}`}>I already have a Sanqo login</Link></Button>
              </div>
            ) : email !== info.email.toLowerCase() ? (
              <div className="space-y-3">
                <Alert variant="warning">You are signed in as {email}, but this invitation is for {info.email}.</Alert>
                <form action="/auth/signout" method="post"><Button type="submit" variant="outline" className="w-full">Sign out and switch account</Button></form>
              </div>
            ) : (
              <ActionForm action={acceptInvitation} submit={`Join ${info.organisation_name}`} pending="Joining…" hidden={{ token }} />
            )}
          </AuthCard>
        )}
      </div>
    </main>
  );
}
