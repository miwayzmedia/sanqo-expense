// Language: TypeScript
// Validation of the expense editor payload before it is sent to save_expense_draft.
// The database re-validates everything; this gives fast, friendly feedback.
import { z } from "zod";

const uuid = z.string().uuid();
const optionalUuid = z.union([uuid, z.literal(""), z.null()]).optional().transform((v) => v || null);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

export const mileageSchema = z.object({
  from_place: z.string().trim().min(1, "Enter where the journey started").max(200),
  to_place: z.string().trim().min(1, "Enter the destination").max(200),
  via: z.string().trim().max(500).optional().default(""),
  is_round_trip: z.boolean().default(false),
  distance: z.string().regex(/^\d{1,5}(\.\d{1,2})?$/, "Enter the distance, e.g. 12.5"),
  rate_id: uuid,
  odometer_start: z.union([z.string().regex(/^\d{0,9}$/), z.null()]).optional(),
  odometer_end: z.union([z.string().regex(/^\d{0,9}$/), z.null()]).optional(),
});

export const expensePayloadSchema = z.object({
  description: z.string().max(2000).default(""),
  category_id: optionalUuid,
  merchant_name: z.string().trim().max(200).optional().default(""),
  merchant_tax_number: z.string().trim().max(60).optional().default(""),
  receipt_number: z.string().trim().max(100).optional().default(""),
  expense_date: z.union([isoDate, z.literal("")]).optional().default(""),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  amount_minor: z.number().int().positive().max(999_999_999_999).nullable().optional(),
  tax_minor: z.number().int().min(0).max(999_999_999_999).nullable().optional(),
  paid_with: z.enum(["personal_funds", "company_card", "company_account"]).default("personal_funds"),
  department_id: optionalUuid,
  cost_centre_id: optionalUuid,
  project_id: optionalUuid,
  is_billable: z.boolean().default(false),
  justification: z.string().max(2000).optional().default(""),
  employee_fx_rate: z.union([z.string().regex(/^\d{1,7}(\.\d{1,12})?$/, "Enter a rate like 0.8571"), z.literal(""), z.null()]).optional(),
  mileage: mileageSchema.optional(),
});

export type ExpensePayload = z.infer<typeof expensePayloadSchema>;

/** Shape passed to public.save_expense_draft(p_data). */
export function toDbPayload(p: ExpensePayload): Record<string, unknown> {
  return {
    description: p.description,
    category_id: p.category_id,
    merchant_name: p.merchant_name,
    merchant_tax_number: p.merchant_tax_number,
    receipt_number: p.receipt_number,
    expense_date: p.expense_date || null,
    currency: p.currency,
    amount_minor: p.amount_minor ?? null,
    tax_minor: p.tax_minor ?? null,
    paid_with: p.paid_with,
    department_id: p.department_id,
    cost_centre_id: p.cost_centre_id,
    project_id: p.project_id,
    is_billable: p.is_billable,
    justification: p.justification,
    employee_fx_rate: p.employee_fx_rate || null,
    ...(p.mileage ? { mileage: { ...p.mileage, odometer_start: p.mileage.odometer_start || null, odometer_end: p.mileage.odometer_end || null } } : {}),
  };
}
