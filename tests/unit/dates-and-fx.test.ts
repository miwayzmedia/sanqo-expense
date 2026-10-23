// Language: TypeScript — calendar dates, financial years and the ECB feed parser
import { describe, expect, it } from "vitest";
import { addDays, financialYearFor, formatDate, parseDateInput, relativeDays, todayIn } from "@/lib/dates";
import { parseEcbDaily } from "@/lib/fx/ecb";

describe("dates", () => {
  it("formats calendar dates without timezone shifts", () => {
    expect(formatDate("2026-04-05")).toBe("05/04/2026");
    expect(formatDate("2026-04-05", "en-US")).toBe("04/05/2026");
    expect(formatDate(null)).toBe("—");
  });
  it("parses UK and ISO input and rejects impossible dates", () => {
    expect(parseDateInput("05/04/2026")).toBe("2026-04-05");
    expect(parseDateInput("2026-02-29")).toBeNull();
    expect(parseDateInput("31/04/2026")).toBeNull();
  });
  it("computes today in the organisation's time zone", () => {
    const t = new Date("2026-10-22T23:30:00Z");
    expect(todayIn("Europe/London", t)).toBe("2026-10-23");
    expect(todayIn("America/New_York", t)).toBe("2026-10-22");
  });
  it("financial years honour the configured start", () => {
    expect(financialYearFor("2026-04-05", 4, 6).label).toBe("FY 2025/26");
    expect(financialYearFor("2026-04-06", 4, 6).start).toBe("2026-04-06");
    expect(financialYearFor("2026-06-01", 1, 1).label).toBe("FY 2026");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(relativeDays("2026-10-25", "2026-10-22")).toBe(3);
  });
});

describe("ECB daily feed", () => {
  const xml = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-10-21'>
    <Cube currency='USD' rate='1.0832'/><Cube currency='JPY' rate='162.40'/><Cube currency='GBP' rate='0.85710'/>
    <Cube currency='CHF' rate='0.9461'/><Cube currency='SEK' rate='11.52'/></Cube></Cube></gesmes:Envelope>`;
  it("extracts the date and rates", () => {
    const r = parseEcbDaily(xml);
    expect(r.date).toBe("2026-10-21");
    expect(r.rates.GBP).toBe(0.8571);
    expect(Object.keys(r.rates)).toHaveLength(5);
  });
  it("refuses a truncated feed", () => {
    expect(() => parseEcbDaily("<Cube time='2026-10-21'><Cube currency='USD' rate='1.08'/></Cube>")).toThrow(/too few/);
    expect(() => parseEcbDaily("<html>maintenance</html>")).toThrow(/no date/);
  });
});
