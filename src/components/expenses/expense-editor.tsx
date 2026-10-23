"use client";
// Language: TypeScript (React)
// Expense editor for receipt-based expenses and mileage claims. Uploads go straight to
// private storage through a one-time signed URL; the server validates the bytes. AI
// suggestions only ever fill empty fields and every value must be confirmed by the employee.
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Camera, FileText, Loader2, ScanLine, Sparkles, Trash2, TriangleAlert, Upload } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { formatMoney, minorToDecimalString, parseMoneyToMinor, previewConversion } from "@/lib/money";
import type { DocumentRow, MileageRate, Option, ReviewFlag } from "@/lib/types";
import { saveExpense, submitExpense, discardDraft, removeDraftDocument, markExtractionApplied } from "@/app/(app)/expenses/actions";
import { Alert, Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label, NativeSelect, Textarea, FieldError } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FlagList } from "@/components/status";
import { cn } from "@/lib/utils";

export interface EditorValues {
  description: string;
  category_id: string;
  merchant_name: string;
  receipt_number: string;
  expense_date: string;
  currency: string;
  amount: string;
  tax: string;
  paid_with: "personal_funds" | "company_card" | "company_account";
  department_id: string;
  cost_centre_id: string;
  project_id: string;
  is_billable: boolean;
  justification: string;
  employee_fx_rate: string;
  // mileage
  from_place: string;
  to_place: string;
  via: string;
  is_round_trip: boolean;
  distance: string;
  rate_id: string;
  odometer_start: string;
  odometer_end: string;
}

export interface EditorProps {
  mode: "standard" | "mileage";
  expenseId: string | null;
  reference: string | null;
  status: string;
  initial: EditorValues;
  initialFlags: ReviewFlag[];
  documents: DocumentRow[];
  options: { categories: Option[]; departments: Option[]; costCentres: Option[]; projects: Array<Option & { is_billable: boolean }>;
             currencies: Array<{ code: string; name: string }>; mileageRates: MileageRate[] };
  baseCurrency: string;
  allowEmployeeFx: boolean;
  features: { multi_currency: boolean; projects: boolean; ai: boolean };
  maxUploadMb: number;
  today: string;
  locked: boolean;
}

interface Extraction {
  extractionId: string;
  result: {
    merchant_name?: string | null; supplier_name?: string | null; document_number?: string | null; purchase_date?: string | null;
    currency?: string | null; gross_minor?: number | null; vat_minor?: number | null; suggested_category?: string | null;
    uncertain_fields: string[]; warnings: string[];
  };
}

export function ExpenseEditor(props: EditorProps) {
  const router = useRouter();
  const [v, setV] = useState<EditorValues>(props.initial);
  const [id, setId] = useState<string | null>(props.expenseId);
  const [flags, setFlags] = useState<ReviewFlag[]>(props.initialFlags);
  const [docs, setDocs] = useState<DocumentRow[]>(props.documents);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<null | "upload" | "scan">(null);
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [aiFilled, setAiFilled] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const mileage = props.mode === "mileage";
  const set = <K extends keyof EditorValues>(k: K, val: EditorValues[K]) => {
    setV((s) => ({ ...s, [k]: val }));
    setAiFilled((s) => { if (!s.has(k)) return s; const n = new Set(s); n.delete(k); return n; });
  };

  const rate = props.options.mileageRates.find((r) => r.id === v.rate_id);
  const currency = mileage ? rate?.currency ?? props.baseCurrency : v.currency;
  const amountMinor = useMemo(() => {
    if (mileage) {
      const d = Number(v.distance || 0) * (v.is_round_trip ? 2 : 1);
      return rate && d > 0 ? Math.round(d * Number(rate.rate_minor)) : null; // preview only; the server calculates tiers
    }
    try { return parseMoneyToMinor(v.amount, v.currency); } catch { return null; }
  }, [mileage, v.distance, v.is_round_trip, v.amount, v.currency, rate]);
  const foreign = currency !== props.baseCurrency;
  const fxPreview = foreign && v.employee_fx_rate && amountMinor ? previewConversion(amountMinor, currency, props.baseCurrency, v.employee_fx_rate) : null;

  function payload() {
    let amount_minor: number | null = null;
    let tax_minor: number | null = null;
    if (!mileage) {
      amount_minor = parseMoneyToMinor(v.amount, v.currency);
      tax_minor = parseMoneyToMinor(v.tax, v.currency);
    }
    return {
      description: v.description, category_id: v.category_id || null, merchant_name: v.merchant_name,
      receipt_number: v.receipt_number, expense_date: v.expense_date, currency: mileage ? undefined : v.currency,
      amount_minor, tax_minor, paid_with: v.paid_with, department_id: v.department_id || null,
      cost_centre_id: v.cost_centre_id || null, project_id: v.project_id || null, is_billable: v.is_billable,
      justification: v.justification, employee_fx_rate: foreign && props.allowEmployeeFx ? v.employee_fx_rate || null : null,
      ...(mileage ? { mileage: { from_place: v.from_place, to_place: v.to_place, via: v.via, is_round_trip: v.is_round_trip,
        distance: v.distance, rate_id: v.rate_id, odometer_start: v.odometer_start || null, odometer_end: v.odometer_end || null } } : {}),
    };
  }

  function run(kind: "save" | "submit") {
    setError(null);
    let data;
    try { data = payload(); } catch (e) { setError(e instanceof Error ? e.message : "Please check the amounts"); return; }
    start(async () => {
      if (kind === "submit") {
        if (!id) { setError("Save the draft first"); return; }
        const r = await submitExpense(id, data, confirmed);
        if (r && !r.ok) { setError(r.error ?? "Could not submit"); if (r.data) setFlags(r.data.flags); }
        return;
      }
      const r = await saveExpense(id, data, props.mode);
      if (!r.ok) { setError(r.error ?? "Could not save"); return; }
      if (extraction) { await markExtractionApplied(extraction.extractionId); setExtraction(null); }
      if (r.data) {
        setFlags(r.data.flags);
        if (!id) { setId(r.data.id); router.replace(`/expenses/${r.data.id}/edit`); }
      }
      toast.success("Draft saved");
      router.refresh();
    });
  }

  async function upload(file: File) {
    if (!id) { setError("Save the draft first"); return; }
    if (file.size > props.maxUploadMb * 1024 * 1024) { setError(`The file is too large (maximum ${props.maxUploadMb} MB).`); return; }
    setBusy("upload"); setError(null);
    try {
      const prep = await fetch("/api/documents/upload-url", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expenseId: id, filename: file.name, mimeType: file.type, size: file.size }) });
      const p = await prep.json();
      if (!prep.ok) throw new Error(p.error ?? "Upload not allowed");
      const { error: upErr } = await createClient().storage.from("receipts").uploadToSignedUrl(p.path, p.token, file, { contentType: p.mimeType });
      if (upErr) throw new Error("The upload did not complete. Please try again.");
      const fin = await fetch("/api/documents/finalise", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expenseId: id, path: p.path, filename: file.name, mimeType: p.mimeType, kind: mileage ? "mileage_evidence" : "receipt" }) });
      const f = await fin.json();
      if (!fin.ok) throw new Error(f.error ?? "The file was rejected");
      setDocs((d) => [...d, f.document]);
      if (f.duplicates?.length) toast.warning("This receipt may already have been claimed. Approvers will be told.");
      else toast.success("Receipt attached");
      if (props.features.ai && !mileage) await scan(f.document.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy((b) => (b === "upload" ? null : b));
    }
  }

  async function scan(documentId: string) {
    setBusy("scan");
    try {
      const res = await fetch("/api/extract", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentId }) });
      const body = await res.json();
      if (!res.ok) { toast.info(body.error ?? "Automatic reading is not available. Please enter the details."); return; }
      applyExtraction(body as Extraction);
    } finally { setBusy(null); }
  }

  function applyExtraction(x: Extraction) {
    setExtraction(x);
    const r = x.result;
    const filled = new Set<string>();
    setV((s) => {
      const n = { ...s };
      const fill = (k: keyof EditorValues, val: string | null | undefined) => {
        if (val && !String(s[k] ?? "").trim()) { (n as Record<string, unknown>)[k] = val; filled.add(k); }
      };
      fill("merchant_name", r.merchant_name ?? r.supplier_name);
      fill("receipt_number", r.document_number);
      fill("expense_date", r.purchase_date);
      if (r.currency && props.options.currencies.some((c) => c.code === r.currency) && (props.features.multi_currency || r.currency === props.baseCurrency) && !s.amount) {
        n.currency = r.currency; filled.add("currency");
      }
      const cur = n.currency;
      if (r.gross_minor != null) fill("amount", minorToDecimalString(r.gross_minor, cur));
      if (r.vat_minor != null) fill("tax", minorToDecimalString(r.vat_minor, cur));
      const cat = r.suggested_category && props.options.categories.find((c) => c.name.toLowerCase() === r.suggested_category!.toLowerCase());
      if (cat && !s.category_id) { n.category_id = cat.id; filled.add("category_id"); }
      return n;
    });
    setAiFilled(filled);
    toast.success("Receipt read. Please check the highlighted fields.");
  }

  async function removeDoc(docId: string) {
    if (!id) return;
    const r = await removeDraftDocument(docId, id);
    if (!r.ok) { toast.error(r.error ?? "Could not remove"); return; }
    setDocs((d) => d.filter((x) => x.id !== docId));
  }

  const uncertain = new Set(extraction?.result.uncertain_fields ?? []);
  const hl = (k: string, src = k) => cn((aiFilled.has(k)) && "ring-2 ring-mint", uncertain.has(src) && "ring-2 ring-amber-400");
  const needsJustification = flags.some((f) => f.code === "justification_required");

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="space-y-6">
        {!mileage && (
          <Card>
            <CardHeader><CardTitle>Receipt or invoice</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {docs.length > 0 && (
                <ul className="space-y-2">
                  {docs.map((d) => (
                    <li key={d.id} className="flex items-center gap-3 rounded-lg border bg-cream px-3 py-2 text-sm">
                      <FileText className="h-4 w-4 text-brand" aria-hidden />
                      <a href={`/api/documents/${d.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate font-medium hover:underline">{d.original_filename}</a>
                      {props.features.ai && <Button type="button" size="sm" variant="ghost" onClick={() => scan(d.id)} disabled={busy !== null || props.locked}><ScanLine /> Read</Button>}
                      {props.status === "draft" && !props.locked && <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${d.original_filename}`} onClick={() => removeDoc(d.id)}><Trash2 /></Button>}
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
                <Button type="button" size="lg" className="sm:hidden" onClick={() => cameraRef.current?.click()} disabled={busy !== null || props.locked}><Camera /> Take photo</Button>
                <Button type="button" size="lg" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy !== null || props.locked}>
                  {busy === "upload" ? <Loader2 className="animate-spin" /> : <Upload />} {docs.length ? "Add another file" : "Upload receipt"}
                </Button>
              </div>
              {busy === "scan" && <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><Loader2 className="h-4 w-4 animate-spin" /> Reading your receipt…</p>}
              <p className="text-xs text-muted-foreground">JPEG, PNG, WebP, HEIC or PDF up to {props.maxUploadMb} MB. Files are stored privately and kept as evidence.</p>
              {extraction && (
                <Alert variant="info">
                  <p className="flex items-center gap-2 font-medium"><Sparkles className="h-4 w-4" /> Suggestions from your receipt</p>
                  <p className="mt-1">Fields outlined in mint were filled in for you. Amber means the receipt was unclear. Check every value before submitting — you are confirming it, not the AI.</p>
                  {extraction.result.warnings.map((w) => <p key={w} className="mt-1 text-amber-900">• {w}</p>)}
                </Alert>
              )}
            </CardContent>
          </Card>
        )}

        {mileage && (
          <Card>
            <CardHeader><CardTitle>Journey</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <F label="From" id="from_place"><Input id="from_place" value={v.from_place} onChange={(e) => set("from_place", e.target.value)} disabled={props.locked} required /></F>
              <F label="To" id="to_place"><Input id="to_place" value={v.to_place} onChange={(e) => set("to_place", e.target.value)} disabled={props.locked} required /></F>
              <F label="Via (optional)" id="via" className="sm:col-span-2"><Input id="via" value={v.via} onChange={(e) => set("via", e.target.value)} disabled={props.locked} /></F>
              <F label={`Distance one way (${rate?.unit === "km" ? "km" : "miles"})`} id="distance">
                <Input id="distance" inputMode="decimal" value={v.distance} onChange={(e) => set("distance", e.target.value.replace(/[^\d.]/g, ""))} disabled={props.locked} required />
              </F>
              <F label="Vehicle and rate" id="rate_id">
                <NativeSelect id="rate_id" value={v.rate_id} onChange={(e) => set("rate_id", e.target.value)} disabled={props.locked} required>
                  <option value="">Choose…</option>
                  {props.options.mileageRates.map((r) => <option key={r.id} value={r.id}>{r.name} — {Number(r.rate_minor)}{r.currency === "GBP" ? "p" : ` ${r.currency} minor units`}/{r.unit}</option>)}
                </NativeSelect>
              </F>
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={v.is_round_trip} onChange={(e) => set("is_round_trip", e.target.checked)} disabled={props.locked} className="h-4 w-4 accent-[var(--primary)]" />
                Return journey (distance is doubled)
              </label>
              <F label="Odometer start (optional)" id="odometer_start"><Input id="odometer_start" inputMode="numeric" value={v.odometer_start} onChange={(e) => set("odometer_start", e.target.value.replace(/\D/g, ""))} disabled={props.locked} /></F>
              <F label="Odometer end (optional)" id="odometer_end"><Input id="odometer_end" inputMode="numeric" value={v.odometer_end} onChange={(e) => set("odometer_end", e.target.value.replace(/\D/g, ""))} disabled={props.locked} /></F>
              {props.options.mileageRates.length === 0 && <Alert variant="warning" className="sm:col-span-2">No mileage rates are set up yet. Ask Finance to add one under Company settings → Mileage.</Alert>}
              {rate?.threshold_units && <p className="text-xs text-muted-foreground sm:col-span-2">This rate changes after {Number(rate.threshold_units).toLocaleString()} {rate.unit}s in the financial year. The final amount is calculated from your year-to-date distance when you submit.</p>}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader><CardTitle>Details</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <F label="What was it for?" id="description" className="sm:col-span-2" hint="In your own words — approvers read this.">
              <Textarea id="description" value={v.description} onChange={(e) => set("description", e.target.value)} maxLength={2000} disabled={props.locked} required />
            </F>
            {!mileage && (
              <>
                <F label="Merchant" id="merchant_name"><Input id="merchant_name" className={hl("merchant_name", "supplier_name")} value={v.merchant_name} onChange={(e) => set("merchant_name", e.target.value)} disabled={props.locked} /></F>
                <F label="Receipt / invoice number" id="receipt_number"><Input id="receipt_number" className={hl("receipt_number", "document_number")} value={v.receipt_number} onChange={(e) => set("receipt_number", e.target.value)} disabled={props.locked} /></F>
              </>
            )}
            <F label="Date" id="expense_date"><Input id="expense_date" type="date" max={props.today} className={hl("expense_date", "purchase_date")} value={v.expense_date} onChange={(e) => set("expense_date", e.target.value)} disabled={props.locked} required /></F>
            <F label="Category" id="category_id">
              <NativeSelect id="category_id" className={hl("category_id")} value={v.category_id} onChange={(e) => set("category_id", e.target.value)} disabled={props.locked} required>
                <option value="">Choose…</option>
                {props.options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </NativeSelect>
            </F>
            {!mileage && (
              <>
                <F label="Currency" id="currency">
                  <NativeSelect id="currency" className={hl("currency")} value={v.currency} onChange={(e) => set("currency", e.target.value)} disabled={props.locked || !props.features.multi_currency}>
                    {(props.features.multi_currency ? props.options.currencies : props.options.currencies.filter((c) => c.code === props.baseCurrency || c.code === v.currency))
                      .map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
                  </NativeSelect>
                </F>
                <F label={`Total paid (${v.currency})`} id="amount">
                  <Input id="amount" inputMode="decimal" className={hl("amount", "gross_amount")} value={v.amount} onChange={(e) => set("amount", e.target.value)} disabled={props.locked} required placeholder="0.00" />
                </F>
                <F label="Of which tax / VAT (optional)" id="tax">
                  <Input id="tax" inputMode="decimal" className={hl("tax", "vat_amount")} value={v.tax} onChange={(e) => set("tax", e.target.value)} disabled={props.locked} placeholder="0.00" />
                </F>
                <F label="How was it paid?" id="paid_with">
                  <NativeSelect id="paid_with" value={v.paid_with} onChange={(e) => set("paid_with", e.target.value as EditorValues["paid_with"])} disabled={props.locked}>
                    <option value="personal_funds">With my own money (reimburse me)</option>
                    <option value="company_card">Company card</option>
                    <option value="company_account">Company account / invoice</option>
                  </NativeSelect>
                </F>
              </>
            )}
            {foreign && props.allowEmployeeFx && !mileage && (
              <F label={`Rate: ${props.baseCurrency} per 1 ${currency} (optional)`} id="employee_fx_rate" className="sm:col-span-2"
                hint="Leave blank to use the company's recorded rate for the expense date. Enter the rate from your card statement if it differs.">
                <Input id="employee_fx_rate" inputMode="decimal" value={v.employee_fx_rate} onChange={(e) => set("employee_fx_rate", e.target.value)} disabled={props.locked} />
              </F>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Coding</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <F label="Cost centre" id="cost_centre_id">
              <NativeSelect id="cost_centre_id" value={v.cost_centre_id} onChange={(e) => set("cost_centre_id", e.target.value)} disabled={props.locked}>
                <option value="">None</option>
                {props.options.costCentres.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </NativeSelect>
            </F>
            <F label="Department" id="department_id">
              <NativeSelect id="department_id" value={v.department_id} onChange={(e) => set("department_id", e.target.value)} disabled={props.locked}>
                <option value="">None</option>
                {props.options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </NativeSelect>
            </F>
            {props.features.projects && (
              <>
                <F label="Project" id="project_id">
                  <NativeSelect id="project_id" value={v.project_id} onChange={(e) => set("project_id", e.target.value)} disabled={props.locked}>
                    <option value="">None</option>
                    {props.options.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
                  </NativeSelect>
                </F>
                <label className="flex items-center gap-2 self-end pb-3 text-sm">
                  <input type="checkbox" checked={v.is_billable} onChange={(e) => set("is_billable", e.target.checked)} disabled={props.locked || !v.project_id} className="h-4 w-4 accent-[var(--primary)]" />
                  Rechargeable to the client
                </label>
              </>
            )}
            <F label={needsJustification ? "Justification (required by policy)" : "Justification (optional)"} id="justification" className="sm:col-span-2"
              hint="Explain anything unusual, e.g. why it was over a limit.">
              <Textarea id="justification" value={v.justification} onChange={(e) => set("justification", e.target.value)} maxLength={2000} disabled={props.locked}
                aria-invalid={needsJustification && !v.justification.trim() ? true : undefined} />
            </F>
          </CardContent>
        </Card>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
        <Card>
          <CardHeader><CardTitle>{props.reference ?? (mileage ? "New mileage claim" : "New expense")}</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex items-baseline justify-between"><span className="text-muted-foreground">{mileage ? "Estimated amount" : "Amount"}</span>
              <span className="tabular text-xl font-semibold">{formatMoney(amountMinor, currency)}</span></div>
            {foreign && <p className="text-xs text-muted-foreground">Converted to {props.baseCurrency} when you submit, using {v.employee_fx_rate ? `your rate (≈ ${formatMoney(fxPreview, props.baseCurrency)})` : "the company's recorded rate for the expense date"}. The rate and its source are saved with the claim.</p>}
            {flags.length > 0 && (<div className="border-t pt-3"><p className="mb-2 flex items-center gap-1 font-medium"><TriangleAlert className="h-4 w-4 text-warning" /> Checks</p><FlagList flags={flags} compact /></div>)}
            {error && <Alert variant="destructive">{error}</Alert>}
            {!props.locked && (
              <div className="space-y-2 border-t pt-3">
                <Button type="button" variant="outline" className="w-full" onClick={() => run("save")} disabled={pending || busy !== null}>
                  {pending && <Loader2 className="animate-spin" />} Save draft
                </Button>
                {id && (
                  <>
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--primary)]" />
                      <span>I confirm these details are correct and this was a genuine business expense.</span>
                    </label>
                    <Button type="button" className="w-full" size="lg" onClick={() => run("submit")} disabled={pending || busy !== null || !confirmed}>
                      {pending && <Loader2 className="animate-spin" />} Submit for approval
                    </Button>
                    {props.status === "draft" && (
                      <Button type="button" variant="ghost" className="w-full text-destructive" onClick={() => { if (confirm("Discard this draft? It will be archived.")) start(async () => { const r = await discardDraft(id); if (r && !r.ok) setError(r.error ?? null); }); }}>
                        Discard draft
                      </Button>
                    )}
                  </>
                )}
                {!id && <p className="text-xs text-muted-foreground">Save the claim to calculate the amount, then submit it.</p>}
              </div>
            )}
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}

function F({ label, id, hint, className, children }: { label: string; id: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <FieldError />
    </div>
  );
}
