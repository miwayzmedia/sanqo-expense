// Language: TypeScript (React) — shown by the service worker when the device is offline
import { Logo } from "@/components/brand";

export const metadata = { title: "Offline" };

export default function OfflinePage() {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-cream p-6 text-center">
      <Logo />
      <h1 className="text-xl font-semibold text-brand-dark">You are offline</h1>
      <p className="max-w-sm text-sm text-muted-foreground">Sanqo Expense needs a connection to load your expenses and save changes. Nothing is stored on this device. Try again when you are back online.</p>
    </main>
  );
}
