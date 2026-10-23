// Language: TypeScript
// Email delivery for the notification outbox. Providers: Resend (HTTPS API), SMTP (nodemailer),
// or "log" (development: writes a redacted line to the server log). No provider = nothing sent.
import "server-only";
import { serverEnv } from "@/lib/server-env";
import { publicEnv } from "@/lib/env";

export interface OutgoingEmail { to: string; subject: string; text: string }
export interface SendResult { ok: boolean; providerId?: string; error?: string }

/** Plain-text body → minimal, safe HTML (escaped; links made clickable). */
/**
 * Plain text → minimal HTML. Everything is escaped (including quotes, so nothing can
 * break out of an attribute) and only links to our own site become clickable; any
 * other URL a user typed into a comment or name stays as inert text.
 */
export function toHtml(text: string, siteUrl: string = publicEnv().NEXT_PUBLIC_SITE_URL): string {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  const site = siteUrl.replace(/\/+$/, "");
  const linked = esc.replace(/https?:\/\/[^\s<>"']+/g, (url) =>
    url === site || url.startsWith(`${site}/`) ? `<a href="${url}">${url}</a>` : url);
  return `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#2a1015">
<p style="font-weight:600;color:#800020">Sanqo Expense</p>${linked.split("\n\n").map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("")}
<p style="color:#5f4b4f;font-size:12px">Smarter expenses. Less paperwork. You can change email preferences under My account.</p></div>`;
}

export function renderBody(body: string): string {
  return body.replaceAll("{{site_url}}", publicEnv().NEXT_PUBLIC_SITE_URL);
}

export function emailConfigured(): boolean {
  return serverEnv().EMAIL_PROVIDER !== "none";
}

export async function sendEmail(msg: OutgoingEmail): Promise<SendResult> {
  const env = serverEnv();
  const text = renderBody(msg.text);
  switch (env.EMAIL_PROVIDER) {
    case "resend": {
      if (!env.RESEND_API_KEY) return { ok: false, error: "RESEND_API_KEY missing" };
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [msg.to], subject: msg.subject, text, html: toHtml(text) }),
        signal: AbortSignal.timeout(15000),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      return res.ok ? { ok: true, providerId: body.id } : { ok: false, error: `Resend ${res.status}: ${body.message ?? "error"}` };
    }
    case "smtp": {
      if (!env.SMTP_URL) return { ok: false, error: "SMTP_URL missing" };
      const nodemailer = await import("nodemailer");
      const transport = nodemailer.createTransport(env.SMTP_URL);
      const info = await transport.sendMail({ from: env.EMAIL_FROM, to: msg.to, subject: msg.subject, text, html: toHtml(text) });
      return { ok: true, providerId: info.messageId };
    }
    case "log":
      console.log(JSON.stringify({ level: "info", msg: "email_logged", to: msg.to.replace(/^(.).*@/, "$1***@"), subject: msg.subject }));
      return { ok: true, providerId: `log-${Date.now()}` };
    default:
      return { ok: false, error: "Email provider not configured" };
  }
}
