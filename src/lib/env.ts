import { z } from "zod";

/**
 * Fail-fast environment validation.
 *
 * Server variables are only parsed on the server. Client variables must be
 * referenced as full literal `process.env.NEXT_PUBLIC_*` expressions so the
 * Next.js compiler can inline them into the browser bundle — never index
 * `process.env` dynamically for a public var.
 */

const serverSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  DATABASE_URL: z.string().url(),
  DIRECT_URL: z.string().url().optional(),

  CLERK_SECRET_KEY: z.string().min(1),
  CLERK_WEBHOOK_SECRET: z.string().min(1).optional(),

  // Optional at boot, enforced at the point of use (lib/livekit.ts). Creating
  // an interview or an invite must not require a configured SFU.
  LIVEKIT_URL: z.string().url().or(z.literal("")).optional(),
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  LIVEKIT_WEBHOOK_TOKEN: z.string().optional(),
  APP_INTERNAL_URL: z.string().url().optional(),
  VOICE_PROVIDER: z.enum(["google", "openai"]).default("google"),
  GOOGLE_API_KEY: z.string().optional(),
  INTERVIEW_MIN_WORDS: z.coerce.number().int().min(15).default(50),
  INTERVIEW_MIN_ANSWER_WORDS: z.coerce.number().int().min(3).default(10),
  INTERVIEW_MIN_ANSWERS: z.coerce.number().int().min(1).default(2),
  INTERVIEW_MIN_COVERAGE: z.coerce.number().min(0.1).max(1).default(0.6),
  INTERVIEW_RETENTION_DAYS: z.coerce.number().int().positive().default(90),

  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),

  OPENAI_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  // The AI SDK's Google provider reads this exact name by default.
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1).optional(),
  GROQ_API_KEY: z.string().min(1).optional(),
  GROQ_STT_MODEL: z.string().default("whisper-large-v3"),
  GROQ_TTS_MODEL: z.string().default("canopylabs/orpheus-v1-english"),
  GROQ_REASONING_MODEL: z.string().default("qwen/qwen3.6-27b"),
  // Defaults to google because its free tier needs no credit card.
  EVALUATION_PROVIDER: z.enum(["google", "anthropic", "openai", "groq"]).default("google"),
  EVALUATION_MODEL: z.string().default("gemini-3.6-flash"),
  EVALUATION_FALLBACK_MODEL: z.string().default("gemini-3.5-flash-lite"),

  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Interviews <onboarding@resend.dev>"),

  TOKEN_SIGNING_SECRET: z.string().min(32),
  INTERNAL_API_SECRET: z.string().min(16),
  CRON_SECRET: z.string().min(16).optional(),
  INVITE_TTL_HOURS: z.coerce.number().int().positive().default(168),
});

export type ServerEnv = z.infer<typeof serverSchema>;

let cached: ServerEnv | null = null;

/**
 * Parses and caches server env. Throws a readable aggregate error listing every
 * missing/invalid key rather than dying one variable at a time.
 */
export function serverEnv(): ServerEnv {
  if (cached) return cached;

  // A variable present but empty ("OPENAI_API_KEY=") means "not configured",
  // not "configured as the empty string". Zod's .optional() only tolerates a
  // missing key, so strip the blanks before parsing — otherwise every unused
  // placeholder in .env.local fails min(1) and takes the whole app down.
  const raw = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => value !== undefined && value !== ""),
  );

  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid server environment:\n${issues}`);
  }

  cached = parsed.data;
  return cached;
}

const PROVIDER_KEY = {
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  groq: "GROQ_API_KEY",
} as const;

/**
 * Checked where a model is actually requested, not at boot. Sending an invite
 * or browsing the dashboard must not require an AI key to be configured.
 */
export function assertEvaluationProviderConfigured(): void {
  const env = serverEnv();
  const key = PROVIDER_KEY[env.EVALUATION_PROVIDER];

  if (!env[key]) {
    throw new Error(
      `EVALUATION_PROVIDER is "${env.EVALUATION_PROVIDER}" but ${key} is not set. ` +
        `Get a free key (no credit card) at https://aistudio.google.com/apikey.`,
    );
  }
}

/** True when the SFU is configured well enough to start an interview room. */
export function isLiveKitConfigured(): boolean {
  const env = serverEnv();
  if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) return false;
  if (
    env.LIVEKIT_URL.includes("your-project.livekit.cloud") ||
    env.LIVEKIT_API_KEY.startsWith("APIxxxxxxxx") ||
    env.LIVEKIT_API_SECRET === "..."
  ) {
    return false;
  }
  return true;
}

/** Narrowed LiveKit credentials, or a readable error naming what's missing. */
export function requireLiveKit(): {
  url: string;
  apiKey: string;
  apiSecret: string;
} {
  const env = serverEnv();
  const missing = (
    ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"] as const
  ).filter((k) => !env[k]);

  if (missing.length > 0) {
    throw new Error(
      `LiveKit is not configured — missing ${missing.join(", ")}. ` +
        `Create a free project at https://cloud.livekit.io and copy the keys from Settings.`,
    );
  }

  return {
    url: env.LIVEKIT_URL!,
    apiKey: env.LIVEKIT_API_KEY!,
    apiSecret: env.LIVEKIT_API_SECRET!,
  };
}

/** Inlined at build time — safe to import from client components. */
export const clientEnv = {
  appUrl: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  livekitUrl: process.env.NEXT_PUBLIC_LIVEKIT_URL ?? "",
} as const;

export const isProd = process.env.NODE_ENV === "production";
