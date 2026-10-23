// Language: JavaScript (Node) — mint HS256 API keys for the local test stack
import { createHmac } from "node:crypto";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export function sign(payload, secret) {
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64(payload);
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
export function keys(secret) {
  const exp = Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600;
  return {
    anon: sign({ role: "anon", iss: "supabase", iat: 1, exp }, secret),
    service: sign({ role: "service_role", iss: "supabase", iat: 1, exp }, secret),
  };
}
if (process.argv[2] === "print") {
  const k = keys(process.argv[3]);
  console.log(`ANON_KEY=${k.anon}\nSERVICE_KEY=${k.service}`);
}
