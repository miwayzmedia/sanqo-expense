// Language: TypeScript
// Open-redirect guard for ?next= parameters. A value is accepted only when, resolved
// against a fixed dummy origin, it stays on that origin — this rejects "//evil",
// "/\\evil", "/\tevil", "https://evil", "javascript:" and similar tricks that a
// simple startsWith("/") check misses (browsers strip tabs/newlines and treat "\" as "/").
const BASE = "https://sanqo.invalid";

export function safeNext(next: unknown, fallback = "/dashboard"): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 512) return fallback;
  // Control characters and backslashes never belong in an in-app path.
  if (/[\u0000-\u001f\u007f\\]/.test(next) || !next.startsWith("/")) return fallback;
  try {
    const url = new URL(next, BASE);
    if (url.origin !== BASE) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
