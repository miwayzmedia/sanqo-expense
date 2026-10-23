// Language: TypeScript (React) — Data, privacy & email: full company export (org.export_data),
// retention periods and permanent deletion of expired records (org.manage_retention), and the
// email delivery log with retries (org.manage_settings). Each card shows only with its permission.
import Link from "next/link";
import { Archive, Download, Mail } from "lucide-react";
import { has, requirePermission } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { formatDate, formatDateTime } from "@/lib/dates";
import { PageHeader } from "@/components/page-header";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status";
import type { ExpenseStatus } from "@/lib/types";
import { PurgeButton, RetentionForm, RetryButton } from "./controls";

export const metadata = { title: "Data, privacy & email" };

const RECORD_TYPES: Array<{ code: string; label: string; help: string }> = [
  { code: "expenses_and_documents", label: "Expenses and receipts",
    help: "Counted from the end of the financial year the expense belongs to. Only finished expenses (paid, company-paid, rejected or discarded) become eligible." },
  { code: "audit_logs", label: "Audit trail", help: "How long your company intends to keep audit entries. Audit entries are never deleted automatically." },
  { code: "notifications", label: "Notifications", help: "Operational in-app notifications." },
];

const DELIVERY_STATUS: Record<string, { label: string; variant: "secondary" | "default" | "success" | "warning" | "danger" }> = {
  queued: { label: "Queued", variant: "secondary" },
  sending: { label: "Sending", variant: "default" },
  sent: { label: "Sent", variant: "success" },
  failed: { label: "Failed — will retry", variant: "warning" },
  dead: { label: "Gave up", variant: "danger" },
  skipped: { label: "Skipped", variant: "secondary" },
};

interface Candidate { expense_id: string; reference: string; status: ExpenseStatus; expense_date: string | null; eligible_since: string }
interface Delivery {
  id: string; template: string; to_email: string; subject: string; status: string; attempts: number; last_error: string | null;
  created_at: string; sent_at: string | null;
}

const CANDIDATE_LIMIT = 200;

export default async function DataPage() {
  const session = await requirePermission("org.export_data", "org.manage_retention", "org.manage_settings");
  const canExport = has(session, "org.export_data");
  const canRetention = has(session, "org.manage_retention");
  const canEmail = has(session, "org.manage_settings");
  const readOnly = session.org.access_state !== "full";
  const tz = session.org.settings.timezone;
  const supabase = await createClient();

  // Only query what this person is allowed to see; each function re-checks the permission anyway.
  const [policiesRes, candidatesRes, deliveriesRes] = await Promise.all([
    canRetention ? supabase.from("retention_policies").select("record_type, retain_years, notes") : Promise.resolve({ data: null, error: null }),
    canRetention ? supabase.rpc("retention_candidates") : Promise.resolve({ data: null, error: null }),
    canEmail ? supabase.rpc("list_recent_deliveries", { p_limit: 50 }) : Promise.resolve({ data: null, error: null }),
  ]);
  const policies = new Map(((policiesRes.data ?? []) as Array<{ record_type: string; retain_years: number; notes: string | null }>).map((p) => [p.record_type, p]));
  const candidates = (candidatesRes.data ?? []) as Candidate[];
  const deliveries = (deliveriesRes.data ?? []) as Delivery[];

  return (
    <div className="space-y-6">
      <PageHeader title="Data, privacy & email" description="Export your company's data, decide how long records are kept, and check email delivery." />
      {readOnly && (
        <Alert variant="warning">
          Your company is in read-only mode because the subscription is not active. You can still export your data, but retention
          changes, deletions and email retries are switched off.
        </Alert>
      )}

      {canExport && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Download className="h-5 w-5 text-brand" aria-hidden /> Export all company data</CardTitle>
            <CardDescription>
              Download a ZIP file of your company&apos;s data in Sanqo Expense — for your own backups, for an auditor, or to move
              to another system. Large companies may take a minute to prepare, so keep this page open until the download starts.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild variant="outline"><a href="/api/admin/export" download><Download /> Download company data (ZIP)</a></Button>
          </CardContent>
        </Card>
      )}

      {canRetention && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Archive className="h-5 w-5 text-brand" aria-hidden /> Retention</CardTitle>
            <CardDescription>
              Nothing is ever deleted automatically. Set how long each kind of record should be kept, then review expenses that have
              passed their retention period and delete them when you are ready. Confirm the periods your jurisdiction requires
              with your accountant or legal adviser before changing them.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {policiesRes.error && <Alert variant="destructive">We could not load your retention periods. Please refresh the page.</Alert>}
            <div className="space-y-3">
              {RECORD_TYPES.filter((t) => policies.has(t.code)).map((t) => {
                const p = policies.get(t.code)!;
                return <RetentionForm key={t.code} recordType={t.code} label={t.label} help={t.help} years={p.retain_years} notes={p.notes ?? ""} disabled={readOnly} />;
              })}
              {!policiesRes.error && policies.size === 0 && <p className="text-sm text-muted-foreground">No retention periods are set up for your company yet.</p>}
            </div>

            <div className="space-y-3">
              <h3 className="font-semibold">Expenses past their retention period</h3>
              <Alert variant="destructive">
                Deleting is <strong>permanent and cannot be undone</strong>. The expense, its receipts and its approval history are
                destroyed; only an audit entry recording the deletion remains. Consider exporting your data first.
              </Alert>
              {candidatesRes.error && <Alert variant="destructive">We could not check which expenses are eligible. Please refresh the page.</Alert>}
              {!candidatesRes.error && candidates.length === 0 ? (
                <EmptyState icon={Archive} title="Nothing to delete">No expenses have passed their retention period.</EmptyState>
              ) : candidates.length > 0 && (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Expense</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="hidden sm:table-cell">Expense date</TableHead>
                        <TableHead className="hidden sm:table-cell">Eligible since</TableHead>
                        <TableHead><span className="sr-only">Actions</span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {candidates.slice(0, CANDIDATE_LIMIT).map((c) => (
                        <TableRow key={c.expense_id}>
                          <TableCell><Link href={`/expenses/${c.expense_id}`} className="font-medium text-brand-dark hover:underline">{c.reference}</Link></TableCell>
                          <TableCell><StatusBadge status={c.status} /></TableCell>
                          <TableCell className="hidden sm:table-cell">{formatDate(c.expense_date)}</TableCell>
                          <TableCell className="hidden sm:table-cell">{formatDate(c.eligible_since)}</TableCell>
                          <TableCell className="text-right"><PurgeButton expenseId={c.expense_id} reference={c.reference} disabled={readOnly} /></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {candidates.length > CANDIDATE_LIMIT && (
                    <p className="text-xs text-muted-foreground">Showing the oldest {CANDIDATE_LIMIT} of {candidates.length} eligible expenses.</p>
                  )}
                </>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {canEmail && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Mail className="h-5 w-5 text-brand" aria-hidden /> Email delivery</CardTitle>
            <CardDescription>The 50 most recent emails Sanqo Expense sent for your company. Message contents are never shown here.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-2 rounded-lg bg-cream p-3 text-xs sm:grid-cols-2">
              <div><dt className="inline font-semibold">Queued → Sending → Sent: </dt><dd className="inline">the normal path, usually within a minute.</dd></div>
              <div><dt className="inline font-semibold">Failed: </dt><dd className="inline">the mail provider refused or timed out; we retry automatically with increasing waits (2, 4, 8, 16 minutes).</dd></div>
              <div><dt className="inline font-semibold">Gave up: </dt><dd className="inline">still failing after 5 attempts. Check the address, then use Retry.</dd></div>
              <div><dt className="inline font-semibold">Retry: </dt><dd className="inline">puts a failed email back in the queue with a fresh set of attempts.</dd></div>
            </dl>
            {deliveriesRes.error && <Alert variant="destructive">We could not load the email log. Please refresh the page.</Alert>}
            {!deliveriesRes.error && deliveries.length === 0 ? (
              <EmptyState icon={Mail} title="No emails yet">Invitations and notification emails will appear here once sent.</EmptyState>
            ) : deliveries.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="hidden md:table-cell">Attempts</TableHead>
                    <TableHead className="hidden lg:table-cell">Created</TableHead>
                    <TableHead className="hidden lg:table-cell">Sent</TableHead>
                    <TableHead><span className="sr-only">Actions</span></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deliveries.map((d) => {
                    const st = DELIVERY_STATUS[d.status] ?? { label: d.status, variant: "secondary" as const };
                    return (
                      <TableRow key={d.id}>
                        <TableCell className="min-w-[14rem]">
                          <p className="font-medium">{d.subject}</p>
                          <p className="break-all text-xs text-muted-foreground">To {d.to_email} · {d.template.replace(/[._]/g, " ")}</p>
                          {d.last_error && <p className="mt-1 text-xs text-destructive">Last error: {d.last_error}</p>}
                        </TableCell>
                        <TableCell><Badge variant={st.variant}>{st.label}</Badge></TableCell>
                        <TableCell className="hidden md:table-cell tabular">{d.attempts}</TableCell>
                        <TableCell className="hidden whitespace-nowrap lg:table-cell">{formatDateTime(d.created_at, tz)}</TableCell>
                        <TableCell className="hidden whitespace-nowrap lg:table-cell">{formatDateTime(d.sent_at, tz)}</TableCell>
                        <TableCell className="text-right">
                          {(d.status === "failed" || d.status === "dead") && <RetryButton id={d.id} to={d.to_email} disabled={readOnly} />}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
