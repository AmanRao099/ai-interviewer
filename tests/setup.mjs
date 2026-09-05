import { registerHooks } from "node:module";

// Only neutralize Next's build-time marker, never Prisma/auth/provider behavior.
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") return { url: new URL("./server-only.mjs", import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
} });
Object.assign(process.env, {
  CLERK_WEBHOOK_SECRET: "whsec_dGVzdC1zaWduaW5nLXNlY3JldA==",
  NODE_ENV: "test", CLERK_SECRET_KEY: "sk_test_fixture", TOKEN_SIGNING_SECRET: "test-signing-secret-only-32-bytes-long",
  INTERNAL_API_SECRET: "test-internal-secret-only", NEXT_PUBLIC_APP_URL: "https://app.example.test",
  NEXT_PUBLIC_LIVEKIT_URL: "wss://rooms.example.test", LIVEKIT_URL: "wss://rooms.example.test",
  LIVEKIT_API_KEY: "test-key", LIVEKIT_API_SECRET: "test-livekit-secret-32-bytes-long", CRON_SECRET: "test-cron-secret-long",
  GOOGLE_GENERATIVE_AI_API_KEY: "test-google-key", GOOGLE_API_KEY: "test-google-key",
  APP_INTERNAL_URL: "https://app.example.test",
});
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/unused_test";
process.env.DIRECT_URL = process.env.DATABASE_URL;
