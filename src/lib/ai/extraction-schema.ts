// Language: TypeScript
// Contract between the AI model and Sanqo Expense.
//   1. RAW_JSON_SCHEMA constrains the model's output (structured outputs).
//   2. rawExtractionSchema (Zod) re-validates whatever comes back — never trust the model.
//   3. normaliseExtraction() converts decimals to pence, checks dates/VAT numbers/totals
//      and marks anything doubtful as uncertain. Nothing is ever invented: missing
//      values stay null.
import { z } from "zod";
import { parseMoneyToMinor } from "@/lib/money";
import { parseDateInput } from "@/lib/dates";

const nullableString = { type: ["string", "null"] } as const;

export const RAW_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "document_type", "supplier_name", "supplier_address", "supplier_vat_number", "document_number",
    "document_date", "due_date", "currency", "net_amount", "vat_rate", "vat_amount", "gross_amount",
    "payment_method_shown", "payment_details_shown", "line_items", "suggested_category",
    "uncertain_fields", "is_legible",
  ],
  properties: {
    document_type: { type: ["string", "null"], enum: ["receipt", "invoice", "other", null] },
    supplier_name: nullableString,
    supplier_address: nullableString,
    supplier_vat_number: nullableString,
    document_number: nullableString,
    document_date: { ...nullableString, description: "YYYY-MM-DD exactly as printed, or null" },
    due_date: { ...nullableString, description: "YYYY-MM-DD, invoices only, or null" },
    currency: { ...nullableString, description: "ISO 4217 code, e.g. GBP" },
    net_amount: { ...nullableString, description: "Decimal string, e.g. 100.00" },
    vat_rate: { ...nullableString, description: "Percentage as a decimal string, e.g. 20" },
    vat_amount: nullableString,
    gross_amount: nullableString,
    payment_method_shown: {
      type: ["string", "null"],
      enum: ["card", "cash", "bank_transfer", "direct_debit", "cheque", "other", null],
    },
    payment_details_shown: { ...nullableString, description: "Only payment facts printed on the document" },
    line_items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity", "net_amount", "vat_amount", "gross_amount"],
        properties: {
          description: { type: "string" },
          quantity: nullableString,
          net_amount: nullableString,
          vat_amount: nullableString,
          gross_amount: nullableString,
        },
      },
    },
    suggested_category: nullableString,
    uncertain_fields: { type: "array", items: { type: "string" } },
    is_legible: { type: "boolean" },
  },
} as const;

const s = z.string().trim().max(500).nullable();

export const rawExtractionSchema = z.object({
  document_type: z.enum(["receipt", "invoice", "other"]).nullable(),
  supplier_name: s,
  supplier_address: s,
  supplier_vat_number: s,
  document_number: s,
  document_date: s,
  due_date: s,
  currency: s,
  net_amount: s,
  vat_rate: s,
  vat_amount: s,
  gross_amount: s,
  payment_method_shown: z.enum(["card", "cash", "bank_transfer", "direct_debit", "cheque", "other"]).nullable(),
  payment_details_shown: s,
  line_items: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(500),
        quantity: s,
        net_amount: s,
        vat_amount: s,
        gross_amount: s,
      }),
    )
    .max(200),
  suggested_category: s,
  uncertain_fields: z.array(z.string().max(60)).max(40),
  is_legible: z.boolean(),
});

export type RawExtraction = z.infer<typeof rawExtractionSchema>;

/** Normalised, storage-ready result (amounts in pence). */
export interface NormalisedExtraction {
  document_type: "receipt" | "invoice" | "other" | null;
  supplier_name: string | null;
  supplier_address: string | null;
  supplier_vat_number: string | null;
  document_number: string | null;
  purchase_date: string | null;
  due_date: string | null;
  currency: string | null;
  net_minor: number | null;
  vat_rate: string | null;
  vat_minor: number | null;
  gross_minor: number | null;
  /** Same as gross_minor; read by the database receipt-mismatch check */
  total_minor: number | null;
  payment_method_shown: RawExtraction["payment_method_shown"];
  payment_details_shown: string | null;
  line_items: Array<{ description: string; quantity: string | null; net_minor: number | null; vat_minor: number | null; gross_minor: number | null }>;
  suggested_category: string | null;
  /** Field names that must be checked by the employee */
  uncertain_fields: string[];
  warnings: string[];
  is_legible: boolean;
}

function money(v: string | null, field: string, uncertain: Set<string>, currency: string): number | null {
  if (v === null || v === "") return null;
  try {
    const n = parseMoneyToMinor(v, currency);
    if (n === null || n < 0) {
      uncertain.add(field);
      return null;
    }
    return n;
  } catch {
    uncertain.add(field);
    return null;
  }
}

const UK_VAT = /^(GB)?(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/;

export function normaliseExtraction(raw: RawExtraction, categoryNames: string[], today: string): NormalisedExtraction {
  const uncertain = new Set(raw.uncertain_fields.map((f) => f.trim()).filter(Boolean));
  const warnings: string[] = [];

  const purchase = raw.document_date ? parseDateInput(raw.document_date) : null;
  if (raw.document_date && !purchase) uncertain.add("purchase_date");
  if (purchase && purchase > today) {
    uncertain.add("purchase_date");
    warnings.push("The document date appears to be in the future.");
  }
  const due = raw.due_date ? parseDateInput(raw.due_date) : null;
  if (raw.due_date && !due) uncertain.add("due_date");

  const currency = raw.currency && /^[A-Za-z]{3}$/.test(raw.currency) ? raw.currency.toUpperCase() : null;
  if (raw.currency && !currency) uncertain.add("currency");

  const cur = currency ?? "GBP";
  const net = money(raw.net_amount, "net_amount", uncertain, cur);
  const vat = money(raw.vat_amount, "vat_amount", uncertain, cur);
  const gross = money(raw.gross_amount, "gross_amount", uncertain, cur);
  if (net !== null && vat !== null && gross !== null && net + vat !== gross) {
    uncertain.add("gross_amount").add("vat_amount").add("net_amount");
    warnings.push("Net + tax does not equal the total on the document. Please check the amounts.");
  }

  let vatRate: string | null = null;
  if (raw.vat_rate) {
    const m = /^(\d{1,2}(?:\.\d{1,2})?)\s*%?$/.exec(raw.vat_rate.trim());
    if (m && Number(m[1]) <= 100) vatRate = m[1];
    else uncertain.add("vat_rate");
  }

  let vatNo = raw.supplier_vat_number ? raw.supplier_vat_number.replace(/[\s.-]/g, "").toUpperCase() : null;
  if (vatNo && vatNo.startsWith("GB") && !UK_VAT.test(vatNo)) {
    uncertain.add("supplier_vat_number");
    warnings.push("The merchant VAT number does not look like a valid UK VAT number.");
  }
  if (vatNo === "") vatNo = null;

  const lineItems = raw.line_items.map((li, i) => ({
    description: li.description,
    quantity: li.quantity,
    net_minor: money(li.net_amount, `line_items.${i}.net_amount`, uncertain, cur),
    vat_minor: money(li.vat_amount, `line_items.${i}.vat_amount`, uncertain, cur),
    gross_minor: money(li.gross_amount, `line_items.${i}.gross_amount`, uncertain, cur),
  }));

  // Only accept a category that actually exists; never invent one.
  const suggested =
    raw.suggested_category && categoryNames.find((c) => c.toLowerCase() === raw.suggested_category!.toLowerCase());

  if (!raw.is_legible) warnings.push("The document was hard to read. Please check every field carefully.");

  return {
    document_type: raw.document_type,
    supplier_name: raw.supplier_name,
    supplier_address: raw.supplier_address,
    supplier_vat_number: vatNo,
    document_number: raw.document_number,
    purchase_date: purchase,
    due_date: due,
    currency,
    net_minor: net,
    vat_rate: vatRate,
    vat_minor: vat,
    gross_minor: gross,
    total_minor: gross,
    payment_method_shown: raw.payment_method_shown,
    payment_details_shown: raw.payment_details_shown,
    line_items: lineItems,
    suggested_category: suggested ?? null,
    uncertain_fields: [...uncertain],
    warnings,
    is_legible: raw.is_legible,
  };
}
