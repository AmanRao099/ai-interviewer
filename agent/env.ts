export function validateAgentEnv(env: NodeJS.ProcessEnv) {
  const required = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "APP_INTERNAL_URL", "INTERNAL_API_SECRET"];
  const missing = required.filter((key) => !env[key]?.trim());
  const voice = env.VOICE_PROVIDER ?? "google";
  if (voice === "google" ? !(env.GOOGLE_API_KEY?.trim() || env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) : voice !== "openai" || !env.OPENAI_API_KEY?.trim()) missing.push("VOICE_PROVIDER/API_KEY");
  try {
    const url = new URL(env.APP_INTERNAL_URL ?? "");
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) missing.push("APP_INTERNAL_URL");
    if (env.NODE_ENV === "production" && (url.protocol !== "https:" || /^(localhost|127\.|\[::1\])/.test(url.hostname))) missing.push("APP_INTERNAL_URL");
  } catch { missing.push("APP_INTERNAL_URL"); }
  try {
    const livekit = new URL(env.LIVEKIT_URL ?? "");
    if (!["ws:", "wss:", "http:", "https:"].includes(livekit.protocol) || livekit.username || livekit.password) missing.push("LIVEKIT_URL");
    if (env.NODE_ENV === "production" && (!["wss:", "https:"].includes(livekit.protocol) || /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(livekit.hostname))) missing.push("LIVEKIT_URL");
  } catch { missing.push("LIVEKIT_URL"); }
  if (missing.length) throw new Error(`Invalid agent configuration: ${[...new Set(missing)].join(", ")}`);
}
