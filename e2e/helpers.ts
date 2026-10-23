// Language: TypeScript — shared end-to-end helpers (local stack; see e2e/README.md)
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { totp } from "../scripts/totp";

export const STATE = path.join(__dirname, ".state");

export interface DemoCreds { password: string; users: Record<string, { email: string; password: string; totp?: string }>; org: string }
export function demo(): DemoCreds {
  return JSON.parse(readFileSync(path.join(STATE, "credentials.json"), "utf8"));
}

/** Secrets of TOTP factors enrolled during a test run, by email. */
export const enrolled = new Map<string, string>();

export async function login(page: Page, email: string, password: string, secret?: string) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  await page.waitForLoadState("networkidle");
  if (page.url().includes("/auth/mfa")) await completeMfa(page, email, secret);
}

/** Completes TOTP enrolment (reading the shown key) or verification. */
export async function completeMfa(page: Page, email: string, secret?: string) {
  const code = page.getByLabel("6-digit code");
  await expect(code).toBeVisible();
  const manual = page.getByText("Or enter this key manually");
  if (await manual.isVisible()) enrolled.set(email, (await manual.locator("code").innerText()).trim());
  const key = secret ?? enrolled.get(email);
  if (!key) throw new Error(`No TOTP secret for ${email}`);
  if ((Date.now() / 1000) % 30 > 26) await page.waitForTimeout(4500); // avoid a code about to expire
  await code.fill(totp(key));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/auth/mfa"));
}

/** Latest email captured by the local SMTP sink for an address. */
export function latestEmail(to: string): { subject: string; html: string; text: string } | null {
  const dir = process.env.E2E_MAIL_DIR ?? path.join(STATE, "mail");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(`-${to}.json`)).sort();
  return files.length ? JSON.parse(readFileSync(path.join(dir, files[files.length - 1]), "utf8")) : null;
}

/** All emails captured for an address, newest first. */
export function emailsTo(to: string): Array<{ subject: string; html: string; text: string }> {
  const dir = process.env.E2E_MAIL_DIR ?? path.join(STATE, "mail");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(`-${to}.json`)).sort().reverse()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
}

/** Waits for any email to the address matching the pattern (delivery order is not guaranteed). */
export async function waitForEmail(to: string, match: RegExp, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const m = emailsTo(to).find((x) => match.test(`${x.subject}\n${x.text ?? ""}\n${x.html ?? ""}`));
    if (m) return m;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No email to ${to} matching ${match}`);
}

export function firstLink(mail: { html?: string; text?: string }, re: RegExp): string {
  const src = `${mail.html ?? ""} ${mail.text ?? ""}`.replace(/&amp;/g, "&");
  const m = src.match(re);
  if (!m) throw new Error("link not found in email");
  return m[0];
}
