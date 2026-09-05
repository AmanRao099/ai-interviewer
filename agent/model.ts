import type { llm } from "@livekit/agents";
import * as google from "@livekit/agents-plugin-google";
import * as openai from "@livekit/agents-plugin-openai";
import type { InterviewJob } from "./types.js";

/**
 * Realtime voice model selection.
 *
 * Both providers are true speech-to-speech: barge-in, VAD and turn detection
 * happen inside the model rather than in a stitched STT -> LLM -> TTS chain.
 *
 * `google` is the default because Gemini Live has a free tier that needs no
 * credit card. Note that Google's free tier may use submitted audio to improve
 * their products — see the README before running real candidates through it.
 */

export type VoiceProvider = "google" | "openai";

export function voiceProvider(): VoiceProvider {
  const configured = process.env.VOICE_PROVIDER?.toLowerCase();
  if (configured === "openai") return "openai";
  if (configured === "google") return "google";
  // Infer from whichever key is present, preferring the free one.
  if (process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY) return "google";
  if (process.env.OPENAI_API_KEY) return "openai";
  return "google";
}

// Gemini voices are named after stars, OpenAI's are lowercase words. A template
// authored for one provider must not hand an unusable voice id to the other.
const GEMINI_VOICES = new Set([
  "Achernar", "Achird", "Algenib", "Algieba", "Alnilam", "Aoede", "Autonoe",
  "Callirrhoe", "Charon", "Despina", "Enceladus", "Erinome", "Fenrir", "Gacrux",
  "Iapetus", "Kore", "Laomedeia", "Leda", "Orus", "Pulcherrima", "Puck",
  "Rasalgethi", "Sadachbia", "Sadaltager", "Schedar", "Sulafat", "Umbriel",
  "Vindemiatrix", "Zephyr", "Zubenelgenubi",
]);

const OPENAI_VOICES = new Set([
  "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar",
]);

/** Warm and even-paced — a good default for an interviewer. */
const GEMINI_DEFAULT_VOICE = "Charon";
const OPENAI_DEFAULT_VOICE = "alloy";

function resolveVoice(provider: VoiceProvider, configured: string): string {
  if (provider === "google") {
    return GEMINI_VOICES.has(configured) ? configured : GEMINI_DEFAULT_VOICE;
  }
  return OPENAI_VOICES.has(configured) ? configured : OPENAI_DEFAULT_VOICE;
}

export function createRealtimeModel(
  job: InterviewJob,
  instructions: string,
): llm.RealtimeModel {
  const provider = voiceProvider();
  const voice = resolveVoice(provider, job.voiceId);

  if (provider === "google") {
    return new google.realtime.RealtimeModel({
      apiKey: process.env.GOOGLE_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      model: process.env.GEMINI_REALTIME_MODEL ?? "gemini-2.5-flash",
      instructions,
      voice,
      language: job.language,
      modalities: ["AUDIO"] as never,
      temperature: 0.6,
      // Both directions must be transcribed: the candidate's words are the
      // evidence, and the agent's are needed to align answers to questions.
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        automaticActivityDetection: {
          // Interview answers include thinking pauses; allow these before replying.
          silenceDurationMs: 1800,
          prefixPaddingMs: 300,
        },
      },
      // Bound accumulated audio context without restarting the live connection.
      // Older conversation detail may be evicted; persisted transcripts are unaffected.
      contextWindowCompression: {
        triggerTokens: "16000",
        slidingWindow: { targetTokens: "8000" },
      },
    });
  }

  return new openai.realtime.RealtimeModel({
    apiKey: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime",
    voice,
    modalities: ["text", "audio"],
    inputAudioTranscription: { model: "whisper-1", language: job.language.slice(0, 2) },
    inputAudioNoiseReduction: { type: "near_field" },
    turnDetection: {
      type: "semantic_vad",
      // Wait for a complete thought instead of treating a short pause as an answer.
      eagerness: "low",
      create_response: true,
      interrupt_response: job.interruptible,
    },
    maxSessionDuration: job.maxDurationMinutes * 60 + 120,
  });
}
