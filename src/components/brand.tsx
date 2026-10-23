// Language: TypeScript (React) — Sanqo Expense wordmark and tagline
import { cn } from "@/lib/utils";

export const TAGLINE = "Smarter expenses. Less paperwork.";

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("h-8 w-8 shrink-0 rounded-[10px] ring-1 ring-gold/60", className)} aria-hidden="true">
      <rect width="64" height="64" rx="16" fill="#800020" />
      <path d="M44 20.5c-3.6-2.9-8.4-4.3-13.2-3.6-6.2.9-9.8 4.7-9.8 9.6 0 4.6 3.5 7.1 10 8.5 5.4 1.2 7 2.2 7 3.9 0 2.1-2.4 3.1-6 3.1-4 0-7.9-1.4-11.5-4l-3.2 6c4.1 3.2 9.3 4.9 14.8 4.9 9 0 14.8-4.4 14.8-11.4 0-5.5-3.4-8.3-10.7-10.2-5-1.3-6.7-2.1-6.7-3.8 0-1.7 2-2.7 5.1-2.7 3.4 0 6.6 1 9.6 3.1z" fill="#FBF8F1" />
      <circle cx="48" cy="46" r="5" fill="#E5C76B" />
    </svg>
  );
}

export function Logo({ className, compact = false, inverted = false }: { className?: string; compact?: boolean; inverted?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", className)}>
      <LogoMark />
      {!compact && (
        <span className={cn("text-lg", inverted ? "text-cream" : "text-brand-dark")}>
          Sanqo <span className={inverted ? "text-mint" : "text-brand"}>Expense</span>
        </span>
      )}
    </span>
  );
}
