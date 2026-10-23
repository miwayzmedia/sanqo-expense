// Language: TypeScript — TOTP helper (RFC 6238 vector) and permission/feature-driven navigation
import { describe, expect, it } from "vitest";
import { totp } from "../../scripts/totp";
import { NAV_ITEMS, canSeeNav } from "@/lib/permissions";

describe("totp", () => {
  it("matches the RFC 6238 SHA-1 test vector", () => {
    // Secret "12345678901234567890" in base32; T = 59 s → 94287082 (8 digits) → last 6 digits 287082
    expect(totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59_000)).toBe("287082");
  });
});

describe("navigation", () => {
  const labels = (perms: string[], features: Record<string, boolean>) =>
    NAV_ITEMS.filter((i) => canSeeNav(i, new Set(perms), features)).map((i) => i.label);
  it("employees see only their own pages", () => {
    expect(labels(["expenses.create_own"], {})).toEqual(["Home", "New expense", "My expenses"]);
  });
  it("hides modules that are switched off even with permission", () => {
    expect(labels(["reimbursements.manage"], { reimbursements: false })).not.toContain("Reimbursements");
    expect(labels(["reimbursements.manage"], { reimbursements: true })).toContain("Reimbursements");
  });
});
