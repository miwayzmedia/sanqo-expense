// Language: TypeScript (React) — public product page for expense.sanqo.com
import Link from "next/link";
import { ArrowRight, BarChart3, Building2, Car, CheckCircle2, Globe2, ScanLine, ShieldCheck, Wallet, Workflow } from "lucide-react";
import { Logo, TAGLINE } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { getSession } from "@/lib/auth/session";

export const metadata = { title: { absolute: `Sanqo Expense — ${TAGLINE}` } };

const FEATURES = [
  { icon: ScanLine, title: "Snap a receipt, done", text: "AI reads the merchant, date, amount and tax. Your people check it in seconds — nothing is ever invented." },
  { icon: Workflow, title: "Approvals that fit you", text: "Line manager, finance, cost-centre owners or anyone you choose. Multi-step rules, delegation and clear reasons." },
  { icon: ShieldCheck, title: "Policies built in", text: "Limits, receipt rules and justifications checked before anything is submitted, with duplicate detection." },
  { icon: Car, title: "Mileage made simple", text: "Approved rates per vehicle, year-to-date thresholds handled for you, journeys recorded as evidence." },
  { icon: Globe2, title: "Any currency", text: "Spend abroad, report at home. Every conversion records its rate, date and source — and never changes later." },
  { icon: Wallet, title: "Reimbursements without spreadsheets", text: "A queue of approved claims, payment batches, bank files and a clear paid/unpaid trail." },
  { icon: BarChart3, title: "Budgets and reports", text: "Budgets by team, project or cost centre with alerts. Dashboards and exports your accountant will like." },
  { icon: Building2, title: "For any business", text: "Construction to consultancy, charities to retail. Each company gets its own secure, isolated workspace." },
];

export default async function Home() {
  const session = await getSession();
  return (
    <div className="min-h-dvh bg-cream">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <nav className="flex items-center gap-2" aria-label="Account">
          {session ? <Button asChild><Link href="/dashboard">Open Sanqo Expense</Link></Button> : (
            <><Button asChild variant="ghost"><Link href="/login">Sign in</Link></Button>
              <Button asChild><Link href="/signup">Start free trial</Link></Button></>
          )}
        </nav>
      </header>
      <main id="main">
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-5 pb-16 pt-10 lg:grid-cols-2 lg:pt-16">
          <div>
            <p className="mb-4 inline-flex rounded-full bg-mint-soft px-3 py-1 text-sm font-semibold text-brand">Expense management for growing teams</p>
            <h1 className="text-4xl font-bold leading-tight tracking-tight text-brand-dark sm:text-6xl">Smarter expenses.<br /><span className="text-brand">Less paperwork.</span></h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">Sanqo Expense takes claims from receipt to reimbursement: capture, check, approve, pay and report — with the controls finance teams need and the simplicity everyone else wants.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild size="xl"><Link href="/signup">Start your 14-day free trial <ArrowRight /></Link></Button>
              <Button asChild size="xl" variant="outline"><Link href="/login">Sign in</Link></Button>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">No card needed. Every feature included during the trial.</p>
          </div>
          <div aria-hidden className="rounded-3xl bg-brand-dark p-6 shadow-xl">
            <div className="rounded-2xl bg-cream p-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Awaiting your approval</p>
              {[["Taxi to client site", "£23.40", "Travel"], ["Team lunch — project kick-off", "£86.00", "Meals"], ["Mileage: Leeds → York", "£22.50", "Mileage"]].map(([t, a, c]) => (
                <div key={t} className="mt-3 flex items-center justify-between rounded-xl bg-white p-3 shadow-sm">
                  <div><p className="text-sm font-medium text-brand-dark">{t}</p><p className="text-xs text-muted-foreground">{c}</p></div>
                  <div className="flex items-center gap-2"><span className="tabular font-semibold">{a}</span><CheckCircle2 className="h-5 w-5 text-brand" /></div>
                </div>
              ))}
            </div>
          </div>
        </section>
        <section className="bg-white py-16" aria-labelledby="features-h">
          <div className="mx-auto max-w-6xl px-5">
            <h2 id="features-h" className="text-3xl font-bold text-brand-dark">Everything between the receipt and the bank</h2>
            <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {FEATURES.map(({ icon: Icon, title, text }) => (
                <article key={title} className="rounded-2xl border bg-cream p-5">
                  <Icon className="mb-4 h-7 w-7 text-brand" aria-hidden />
                  <h3 className="font-semibold text-brand-dark">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{text}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
        <section className="mx-auto max-w-6xl px-5 py-16" aria-labelledby="trust-h">
          <h2 id="trust-h" className="text-2xl font-bold text-brand-dark">Built to be trusted with your numbers</h2>
          <ul className="mt-6 grid gap-3 text-sm sm:grid-cols-2">
            {["Every company's data is isolated at the database level", "Two-step verification for administrators and finance",
              "A tamper-evident audit trail of every change", "Receipts stored privately and kept as evidence",
              "Exact money handling — no rounding surprises", "Export everything, any time"].map((t) => (
              <li key={t} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />{t}</li>
            ))}
          </ul>
        </section>
      </main>
      <footer className="border-t bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
          <span>Sanqo Expense · A Sanqo product</span>
          <nav className="flex gap-4" aria-label="Legal"><Link href="/legal/terms" className="hover:underline">Terms</Link><Link href="/legal/privacy" className="hover:underline">Privacy</Link></nav>
        </div>
      </footer>
    </div>
  );
}
