// Language: TypeScript
// Daily import of ECB reference rates (platform-wide; companies may add their own rates).
import { cronAuthorised } from "@/lib/cron";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseEcbDaily } from "@/lib/fx/ecb";
import { logger, errorInfo } from "@/lib/logger";

const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

export async function GET(req: Request) {
  if (!cronAuthorised(req)) return new Response("Unauthorised", { status: 401 });
  try {
    const res = await fetch(ECB_URL, { signal: AbortSignal.timeout(20000), cache: "no-store" });
    if (!res.ok) throw new Error(`ECB ${res.status}`);
    const { date, rates } = parseEcbDaily(await res.text());
    const { data, error } = await createAdminClient().rpc("import_reference_rates",
      { p_base: "EUR", p_rate_date: date, p_source: "ECB", p_rates: rates } as never);
    if (error) throw new Error(error.message);
    logger.info("fx_imported", { date, count: data });
    return Response.json({ date, imported: data });
  } catch (e) {
    logger.error("fx_import_failed", errorInfo(e));
    return Response.json({ error: "import failed" }, { status: 502 });
  }
}
