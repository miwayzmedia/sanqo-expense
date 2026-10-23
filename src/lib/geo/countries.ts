// Language: TypeScript — ISO 3166-1 alpha-2 codes; names come from Intl.DisplayNames at render time.
export const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AR AT AU AW AZ BA BB BD BE BF BG BH BI BJ BM BN BO BR BS BT BW BY BZ CA CD CF CG CH CI CL CM CN " +
  "CO CR CU CV CW CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FJ FK FM FO FR GA GB GD GE GG GH GI GL GM GN GQ GR GT GU GW GY HK HN " +
  "HR HT HU ID IE IL IM IN IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH " +
  "MK ML MM MN MO MR MT MU MV MW MX MY MZ NA NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD " +
  "SE SG SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WS XK YE ZA ZM ZW"
).split(" ");

/** Sensible defaults when a country is chosen during onboarding. */
export const COUNTRY_DEFAULTS: Record<string, { currency: string; timezone: string }> = {
  GB: { currency: "GBP", timezone: "Europe/London" }, IE: { currency: "EUR", timezone: "Europe/Dublin" },
  US: { currency: "USD", timezone: "America/New_York" }, CA: { currency: "CAD", timezone: "America/Toronto" },
  AU: { currency: "AUD", timezone: "Australia/Sydney" }, NZ: { currency: "NZD", timezone: "Pacific/Auckland" },
  DE: { currency: "EUR", timezone: "Europe/Berlin" }, FR: { currency: "EUR", timezone: "Europe/Paris" },
  ES: { currency: "EUR", timezone: "Europe/Madrid" }, IT: { currency: "EUR", timezone: "Europe/Rome" },
  NL: { currency: "EUR", timezone: "Europe/Amsterdam" }, AE: { currency: "AED", timezone: "Asia/Dubai" },
  IN: { currency: "INR", timezone: "Asia/Kolkata" }, SG: { currency: "SGD", timezone: "Asia/Singapore" },
  ZA: { currency: "ZAR", timezone: "Africa/Johannesburg" }, NG: { currency: "NGN", timezone: "Africa/Lagos" },
  KE: { currency: "KES", timezone: "Africa/Nairobi" }, JP: { currency: "JPY", timezone: "Asia/Tokyo" },
};

export function countryName(code: string, locale = "en-GB"): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

export const INDUSTRIES = [
  "Professional services", "Construction & trades", "Retail", "Hospitality", "Healthcare", "Education", "Technology",
  "Manufacturing", "Logistics & transport", "Energy & utilities", "Charity & non-profit", "Creative & media",
  "Property", "Agriculture", "Finance & insurance", "Public sector", "Other",
];
