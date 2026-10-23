// Language: TypeScript (React) — centred layout for sign-in, sign-up and onboarding
import Link from "next/link";
import { Logo, TAGLINE } from "@/components/brand";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-cream">
      <header className="px-5 py-5 sm:px-8">
        <Link href="/" aria-label="Sanqo Expense home"><Logo /></Link>
      </header>
      <main id="main" className="flex flex-1 items-start justify-center px-4 pb-16 pt-4 sm:items-center">
        <div className="w-full max-w-md">{children}</div>
      </main>
      <footer className="px-5 pb-6 text-center text-xs text-muted-foreground">{TAGLINE} · A Sanqo product</footer>
    </div>
  );
}
