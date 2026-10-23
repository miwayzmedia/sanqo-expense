// Language: TypeScript — currency-aware money parsing, formatting and conversion previews
import { describe, expect, it } from "vitest";
import { formatMoney, minorToDecimalString, minorUnits, parseMoneyToMinor, previewConversion, sumMinor } from "@/lib/money";

describe("minor units", () => {
  it("knows zero- and three-decimal currencies", () => {
    expect(minorUnits("GBP")).toBe(2);
    expect(minorUnits("JPY")).toBe(0);
    expect(minorUnits("KWD")).toBe(3);
  });
});

describe("parseMoneyToMinor", () => {
  it("parses common inputs exactly", () => {
    expect(parseMoneyToMinor("12.5")).toBe(1250);
    expect(parseMoneyToMinor("£1,234.56")).toBe(123456);
    expect(parseMoneyToMinor("0.1")).toBe(10);
    expect(parseMoneyToMinor("")).toBeNull();
    expect(parseMoneyToMinor("3210", "JPY")).toBe(3210);
    expect(parseMoneyToMinor("5.25", "KWD")).toBe(5250);
  });
  it("rejects invalid or over-precise amounts", () => {
    expect(() => parseMoneyToMinor("12.345")).toThrow(/2 decimal/);
    expect(() => parseMoneyToMinor("10.5", "JPY")).toThrow(/no decimal/);
    expect(() => parseMoneyToMinor("abc")).toThrow();
    expect(() => parseMoneyToMinor("1e3")).toThrow();
  });
  it("never suffers floating point drift (0.1 + 0.2)", () => {
    expect(sumMinor([parseMoneyToMinor("0.1"), parseMoneyToMinor("0.2")])).toBe(30);
  });
});

describe("formatting", () => {
  it("formats per currency", () => {
    expect(formatMoney(123456, "GBP")).toBe("£1,234.56");
    expect(formatMoney(-2500, "EUR")).toBe("-€25.00");
    expect(formatMoney(3210, "JPY")).toBe("¥3,210");
    expect(formatMoney(5250, "KWD")).toBe("5.250 KWD");
    expect(formatMoney(null)).toBe("—");
    expect(minorToDecimalString(5250, "KWD")).toBe("5.250");
    expect(minorToDecimalString(7, "GBP")).toBe("0.07");
  });
});

describe("previewConversion (mirrors PostgreSQL round-half-away-from-zero)", () => {
  it("matches the database results used in the SQL tests", () => {
    expect(previewConversion(2350, "EUR", "GBP", "0.85")).toBe(1998);          // 19.975 → 19.98
    expect(previewConversion(100000, "USD", "GBP", "0.772727272727")).toBe(77273);
    expect(previewConversion(3210, "JPY", "GBP", "0.005295950156")).toBe(1700);
    expect(previewConversion(5250, "KWD", "GBP", "2.575757575758")).toBe(1352);
  });
  it("rejects malformed rates", () => {
    expect(previewConversion(100, "EUR", "GBP", "abc")).toBeNull();
    expect(previewConversion(100, "EUR", "GBP", "1.1234567890123")).toBeNull();
  });
});
