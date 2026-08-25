import "server-only";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createGroq } from "@ai-sdk/groq";
import type { LanguageModel } from "ai";
import { assertEvaluationProviderConfigured, serverEnv } from "@/lib/env";

/**
 * Model routing for the two non-realtime AI jobs (rubric generation and
 * evaluation). The realtime voice agent is configured separately in agent/.
 *
 * Google is the default because its free tier needs no credit card. See the
 * data-retention warning in the README before pointing it at real candidates.
 */

let anthropicClient: ReturnType<typeof createAnthropic> | null = null;
let openaiClient: ReturnType<typeof createOpenAI> | null = null;
let googleClient: ReturnType<typeof createGoogleGenerativeAI> | null = null;
let groqClient: ReturnType<typeof createGroq> | null = null;

function anthropic() {
  anthropicClient ??= createAnthropic({ apiKey: serverEnv().ANTHROPIC_API_KEY });
  return anthropicClient;
}

function openai() {
  openaiClient ??= createOpenAI({
    apiKey: serverEnv().OPENAI_API_KEY,
    compatibility: "strict",
  });
  return openaiClient;
}

function google() {
  googleClient ??= createGoogleGenerativeAI({
    apiKey: serverEnv().GOOGLE_GENERATIVE_AI_API_KEY,
  });
  return googleClient;
}

function groq() {
  groqClient ??= createGroq({
    apiKey: serverEnv().GROQ_API_KEY,
  });
  return groqClient;
}

type Provider = "google" | "anthropic" | "openai" | "groq";

function modelFor(provider: Provider, modelId: string): LanguageModel {
  switch (provider) {
    case "google":
      return google()(modelId);
    case "anthropic":
      return anthropic()(modelId);
    case "openai":
      return openai()(modelId);
    case "groq":
      return groq()(modelId);
  }
}

/** Whether a provider has a usable key configured. */
function hasKey(provider: Provider): boolean {
  const env = serverEnv();
  switch (provider) {
    case "google":
      return Boolean(env.GOOGLE_GENERATIVE_AI_API_KEY);
    case "anthropic":
      return Boolean(env.ANTHROPIC_API_KEY);
    case "openai":
      return Boolean(env.OPENAI_API_KEY);
    case "groq":
      return Boolean(env.GROQ_API_KEY);
  }
}

/** Primary model for structured generation. */
export function primaryModel(): LanguageModel {
  assertEvaluationProviderConfigured();
  const env = serverEnv();
  return modelFor(env.EVALUATION_PROVIDER, env.EVALUATION_MODEL);
}

/**
 * Fallback model, used when the primary errors or emits output that fails
 * schema validation — a single provider outage must not strand a candidate's
 * completed interview without a report.
 *
 * Prefers a different provider when one is configured. With only one key
 * present it falls back to a second model on the same provider, which still
 * rescues the common case: a transient overload or a malformed structured
 * response from one model.
 */
export function fallbackModel(): LanguageModel | null {
  const env = serverEnv();
  const primary = env.EVALUATION_PROVIDER;

  const otherProvider = (["google", "anthropic", "openai", "groq"] as const).find(
    (p) => p !== primary && hasKey(p),
  );
  if (otherProvider) {
    return modelFor(otherProvider, defaultModelFor(otherProvider));
  }

  if (env.EVALUATION_FALLBACK_MODEL === env.EVALUATION_MODEL) return null;
  return modelFor(primary, env.EVALUATION_FALLBACK_MODEL);
}

function defaultModelFor(provider: Provider): string {
  switch (provider) {
    case "google":
      return "gemini-2.5-flash";
    case "anthropic":
      return "claude-sonnet-5";
    case "openai":
      return "gpt-4o";
    case "groq":
      return "llama-3.3-70b-versatile";
  }
}

export function primaryModelId(): string {
  const env = serverEnv();
  return `${env.EVALUATION_PROVIDER}:${env.EVALUATION_MODEL}`;
}
