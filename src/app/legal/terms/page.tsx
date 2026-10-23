// Language: TypeScript (React) — Terms of service (DRAFT placeholder: must be written and reviewed by a qualified lawyer before launch)
import Link from "next/link";
import { Logo } from "@/components/brand";
import { Alert } from "@/components/ui/card";

export const metadata = { title: "Terms of service" };

export default function Page() {
  return (
    <main id="main" className="mx-auto max-w-3xl space-y-6 px-5 py-10">
      <Link href="/"><Logo /></Link>
      <h1 className="text-3xl font-bold text-brand-dark">Terms of service</h1>
      <Alert variant="warning">This page is a placeholder. Sanqo must publish its final terms of service here, reviewed by a qualified legal adviser, before Sanqo Expense is offered to customers.</Alert>
      <p className="text-muted-foreground">Questions in the meantime: contact Sanqo.</p>
    </main>
  );
}
