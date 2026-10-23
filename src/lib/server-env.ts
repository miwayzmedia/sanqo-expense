// Language: TypeScript
// Server-only secrets. Importing this from a Client Component fails the build.
// Secrets are never prefixed NEXT_PUBLIC_ and never sent to the browser.
import "server-only";
import { z } from "zod";

const serverSchema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(10),
  APP_ENV: z.enum(["development", "test", "staging", "production"]).default("development"),
  // AI receipt reading
  AI_PROVIDER: z.enum(["anthropic"]).default("anthropic"),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_BASE_URL: z.string().url().optional(),
  AI_MODEL: z.string().min(3).default("claude-sonnet-5-5"),
  AI_TIMEOUT_MS: z.coerce.number().int().min(5000).max(300000).default(60000),
  // Billing
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_API_BASE: z.string().url().optional(),
  // Email
  EMAIL_PROVIDER: z.enum(["resend", "smtp", "log", "none"]).default("none"),
  EMAIL_FROM: z.string().default("Sanqo Expense <no-reply@expense.sanqo.com>"),
  RESEND_API_KEY: z.string().optional(),
  SMTP_URL: z.string().optional(),
  // Scheduled jobs
  CRON_SECRET: z.string().min(16).optional(),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | null = null;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = serverSchema.safeParse({
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY,
    APP_ENV: process.env.APP_ENV || undefined,
    AI_PROVIDER: process.env.AI_PROVIDER || undefined,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || undefined,
    AI_MODEL: process.env.AI_MODEL || undefined,
    AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS || undefined,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || undefined,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET || undefined,
    STRIPE_API_BASE: process.env.STRIPE_API_BASE || undefined,
    EMAIL_PROVIDER: process.env.EMAIL_PROVIDER || undefined,
    EMAIL_FROM: process.env.EMAIL_FROM || undefined,
    RESEND_API_KEY: process.env.RESEND_API_KEY || undefined,
    SMTP_URL: process.env.SMTP_URL || undefined,
    CRON_SECRET: process.env.CRON_SECRET || undefined,
  });
  if (!parsed.success) {
    throw new Error(`Server configuration is invalid: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")} (see .env.example).`);
  }
  cached = parsed.data;
  return cached;
}

export function aiConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export function stripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET);
}
