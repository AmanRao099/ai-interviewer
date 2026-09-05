/** Pure validator, used both by next.config (build) and instrumentation (startup). */
export function validateProductionEnv(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== "production") return;
  const errors: string[] = [];
  const required = ["NEXT_PUBLIC_APP_URL", "NEXT_PUBLIC_LIVEKIT_URL", "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "APP_INTERNAL_URL", "INTERNAL_API_SECRET", "TOKEN_SIGNING_SECRET", "DATABASE_URL", "CLERK_SECRET_KEY", "CLERK_WEBHOOK_SECRET", "CRON_SECRET"];
  for (const key of required) if (!env[key]?.trim()) errors.push(key);
  for (const key of ["NEXT_PUBLIC_APP_URL", "APP_INTERNAL_URL", "NEXT_PUBLIC_LIVEKIT_URL", "LIVEKIT_URL"]) {
    try {
      const url = new URL(env[key] ?? "");
      if (!(key.includes("LIVEKIT") ? ["https:", "wss:"] : ["https:"]).includes(url.protocol)
        || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(url.hostname)
        || url.username || url.password) errors.push(key);
    } catch { errors.push(key); }
  }
  const keys: Record<string, string> = { google: "GOOGLE_GENERATIVE_AI_API_KEY", openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", groq: "GROQ_API_KEY" };
  const provider = env.EVALUATION_PROVIDER ?? "google";
  if (!keys[provider] || !env[keys[provider]!]?.trim()) errors.push(`EVALUATION_PROVIDER/${keys[provider] ?? "unknown"}`);
  const voice = env.VOICE_PROVIDER ?? "google";
  if (voice === "google" ? !(env.GOOGLE_API_KEY?.trim() || env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) : voice !== "openai" || !env.OPENAI_API_KEY?.trim()) errors.push("VOICE_PROVIDER/API_KEY");
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("NEXT_PUBLIC_") && /SECRET|PASSWORD|PRIVATE|API_KEY|DATABASE_URL/.test(key) && value) errors.push(key);
  }
  if (errors.length) throw new Error(`Invalid production configuration: ${[...new Set(errors)].join(", ")}`);
}
