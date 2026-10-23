// Language: TypeScript — expense payload validation and email rendering safety
import { describe, expect, it, vi } from "vitest";
import { expensePayloadSchema, toDbPayload } from "@/lib/validation/expense";

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "test-publishable-key");
vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://expense.sanqo.com");

describe("expense payload", () => {
  it("accepts a typical draft and maps to the database shape", () => {
    const p = expensePayloadSchema.parse({ description: "Taxi", category_id: "", expense_date: "2026-10-20", currency: "EUR",
      amount_minor: 2350, paid_with: "personal_funds", employee_fx_rate: "" });
    const db = toDbPayload(p);
    expect(db.category_id).toBeNull();
    expect(db.employee_fx_rate).toBeNull();
    expect(db.amount_minor).toBe(2350);
  });
  it("rejects bad values before they reach the database", () => {
    expect(expensePayloadSchema.safeParse({ amount_minor: -5 }).success).toBe(false);
    expect(expensePayloadSchema.safeParse({ amount_minor: 1.5 }).success).toBe(false);
    expect(expensePayloadSchema.safeParse({ currency: "pounds" }).success).toBe(false);
    expect(expensePayloadSchema.safeParse({ expense_date: "22/10/2026" }).success).toBe(false);
    expect(expensePayloadSchema.safeParse({ employee_fx_rate: "1,2" }).success).toBe(false);
    expect(expensePayloadSchema.safeParse({ mileage: { from_place: "A", to_place: "B", distance: "-3", rate_id: "x" } }).success).toBe(false);
  });
});

describe("email rendering", () => {
  it("escapes HTML and fills the site URL", async () => {
    const { toHtml, renderBody } = await import("@/lib/email/send");
    const body = renderBody("Hi <script>alert(1)</script>\n\nOpen: {{site_url}}/expenses/1");
    expect(body).toContain("https://expense.sanqo.com/expenses/1");
    const html = toHtml(body);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('<a href="https://expense.sanqo.com/expenses/1">');
  });

  it("never links foreign URLs and escapes quotes", async () => {
    const { toHtml } = await import("@/lib/email/send");
    const html = toHtml('Comment: see https://evil.example/login and "quoted" text', "https://expense.sanqo.com");
    expect(html).not.toContain("<a ");
    expect(html).toContain("https://evil.example/login");
    expect(html).toContain("&quot;quoted&quot;");
    expect(toHtml("https://expense.sanqo.com.evil.example/x", "https://expense.sanqo.com")).not.toContain("<a ");
  });
});

describe("safe redirects", () => {
  it("accepts only same-origin paths", async () => {
    const { safeNext } = await import("@/lib/safe-redirect");
    expect(safeNext("/expenses/1?tab=x")).toBe("/expenses/1?tab=x");
    for (const bad of ["//evil.example", "/\\evil.example", "/\tevil.example", "https://evil.example", "javascript:alert(1)", "", null]) {
      expect(safeNext(bad as string, "/dashboard")).toBe("/dashboard");
    }
  });
});
