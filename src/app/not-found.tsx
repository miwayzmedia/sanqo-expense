// Language: TypeScript (React) — shown for unknown pages and for records the viewer may not access
import Link from "next/link";
import { Logo } from "@/components/brand";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <Logo />
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        This page or record doesn&apos;t exist, or you don&apos;t have permission to see it.
      </p>
      <Link href="/dashboard" className="text-sm font-medium text-brand-dark hover:underline">Back to dashboard</Link>
    </main>
  );
}
