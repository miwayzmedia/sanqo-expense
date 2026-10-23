// Language: TypeScript (React) — accessible, dependency-free horizontal bar list
import { formatMoney } from "@/lib/money";

export function BarList({ items, currency }: { items: Array<{ label: string; value: number }>; currency: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">No data for this period.</p>;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="space-y-2.5">
      {items.map((i) => (
        <li key={i.label} className="text-sm">
          <div className="mb-1 flex justify-between gap-3"><span className="truncate">{i.label}</span><span className="tabular font-medium">{formatMoney(i.value, currency)}</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
            <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(2, Math.round((i.value / max) * 100))}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
