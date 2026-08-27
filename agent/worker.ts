import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  cli,
  defineAgent,
  llm,
  voice,
  WorkerOptions,
  type JobContext,
} from "@livekit/agents";
import { z } from "zod";

import { flushTurns } from "./api.js";
import { createRealtimeModel, voiceProvider } from "./model.js";
import { buildInstructions } from "./prompt.js";
import { jobSchema, type InterviewJob, type PendingTurn } from "./types.js";
import { ShutdownGate } from "./shutdown-gate.js";
import { FlushQueue } from "./flush-queue.js";

// The worker runs from agent/, but the secrets live at the repo root. Load
// .env.local first (Next.js convention, where real keys go) then .env — dotenv
// never overwrites an already-set variable, so .env.local wins, and a real
// process environment beats both.
loadEnv({ path: fileURLToPath(new URL("../.env.local", import.meta.url)) });
loadEnv({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

/**
 * LiveKit realtime interview agent (@livekit/agents v1).
 *
 * One worker process serves many concurrent rooms; LiveKit dispatches a job per
 * room. All interview configuration arrives in the room metadata written by
 * `POST /api/interview/[token]/join`, so this process needs no database access
 * and no secrets beyond the LiveKit + OpenAI keys and the internal API token.
 *
 * Pipeline: OpenAI Realtime (speech-to-speech). Barge-in, VAD and turn
 * detection happen inside the model — one hop instead of the three a
 * Deepgram -> LLM -> ElevenLabs cascade would need.
 */

const FLUSH_INTERVAL_MS = 10_000;
const FLUSH_BATCH_SIZE = 8;

export default defineAgent({
  entry: async (ctx: JobContext) => {
    await ctx.connect();
    console.log(`[agent] connected to room ${ctx.room.name}`);

    const job = parseJob(ctx.room.metadata);
    if (!job) {
      console.error("[agent] room metadata missing or invalid — refusing job");
      ctx.shutdown("invalid_job_metadata");
      return;
    }

    const participant = await ctx.waitForParticipant();
    console.log(`[agent] candidate joined: ${participant.identity}`);

    const state = new InterviewState(job);

    const instructions = buildInstructions(job);
    const model = createRealtimeModel(job, instructions);
    console.log(`[agent] voice provider: ${voiceProvider()}`);

    const agent = new voice.Agent({
      instructions,
      tools: {
        advance_question: llm.tool({
          description:
            "Call immediately before asking each planned question, so the transcript can be aligned to the interview plan.",
          parameters: z.object({
            order: z
              .number()
              .int()
              .describe("The order number of the question you are about to ask"),
          }),
          execute: async ({ order }) => {
            state.markQuestionAsked(order);
            return `Now on question ${order} of ${job.questions.length}.`;
          },
        }),
        end_interview: llm.tool({
          description:
            "End the interview. Call only after your closing remark, or if the candidate asks to stop.",
          parameters: z.object({
            reason: z
              .enum(["completed", "candidate_requested", "time_limit", "technical_issue"])
              .describe("Why the interview is ending"),
          }),
          execute: async ({ reason }) => {
            console.log(`[agent] end_interview: ${reason}`);
            state.markEnding(reason);
            // Let the model finish its closing sentence before tearing down.
            setTimeout(() => void shutdown(ctx, state, reason), 4000);
            return "Interview ended.";
          },
        }),
      },
    });

    const session = new voice.AgentSession({ llm: model });

    // --- Transcript capture ------------------------------------------------
    // Both sides are recorded with millisecond offsets from session start, so
    // the recruiter UI can scrub the recording from any line of transcript.
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (!(item instanceof llm.ChatMessage)) return;

      const text = item.textContent?.trim();
      if (!text) return;

      if (item.role === "user") {
        state.addTurn("CANDIDATE", text, { interrupted: false });
      } else if (item.role === "assistant") {
        state.addTurn("AGENT", text, { interrupted: item.interrupted });
      }
    });

    session.on(voice.AgentSessionEventTypes.Error, (ev) => {
      console.error("[agent] session error", ev.error);
    });

    session.on(voice.AgentSessionEventTypes.Close, () => {
      void shutdown(ctx, state, state.endReason ?? "session_closed");
    });

    await session.start({ agent, room: ctx.room });

    // --- Greeting ----------------------------------------------------------
    // `generateReply` prompts the realtime speech-to-speech model to greet the candidate.
    try {
      await session.generateReply();
    } catch (err) {
      console.error("[agent] failed to generate initial greeting:", err);
    }

    // --- Periodic flush ----------------------------------------------------
    const flushTimer = setInterval(() => {
      void state.flush();
    }, FLUSH_INTERVAL_MS);

    // --- Hard time limit ---------------------------------------------------
    // The agent is instructed to wrap up on its own; this is the backstop for
    // when it does not, so a session can never bill unbounded model time.
    const limitTimer = setTimeout(() => {
      console.warn("[agent] hard time limit reached — ending interview");
      state.addTurn("SYSTEM", "Interview ended automatically at the time limit.");
      void shutdown(ctx, state, "time_limit");
    }, job.maxDurationMinutes * 60_000);

    // --- Candidate leaves --------------------------------------------------
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    ctx.room.on("participantDisconnected", (p) => {
      if (p.identity !== participant.identity) return;
      console.log("[agent] candidate disconnected; waiting for reconnect");
      if (disconnectTimer) clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => {
        void shutdown(ctx, state, "disconnected");
      }, 30_000);
    });
    ctx.room.on("participantConnected", (p) => {
      if (p.identity !== participant.identity || !disconnectTimer) return;
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
      console.log("[agent] candidate reconnected");
    });

    ctx.addShutdownCallback(async () => {
      clearInterval(flushTimer);
      clearTimeout(limitTimer);
      if (disconnectTimer) clearTimeout(disconnectTimer);
      await state.flush(true);
      await session.close().catch(() => {});
    });
  },
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

class InterviewState {
  private readonly startedAt = Date.now();
  private readonly pending = new FlushQueue<PendingTurn>();
  private nextIndex: number;
  private currentQuestionId: string | null = null;
  private questionsAsked = 0;
  private ending: string | null = null;
  private readonly shutdownGate = new ShutdownGate();

  constructor(private readonly job: InterviewJob) {
    this.nextIndex = job.nextTranscriptIndex;
  }

  get sessionId() {
    return this.job.sessionId;
  }

  get endReason() {
    return this.ending;
  }

  markQuestionAsked(order: number) {
    const question = this.job.questions.find((q) => q.order === order);
    this.currentQuestionId = question?.id ?? null;
    this.questionsAsked = Math.max(this.questionsAsked, order);
  }

  markEnding(reason: string) {
    this.ending ??= reason;
  }

  beginShutdown() {
    return this.shutdownGate.begin();
  }

  addTurn(
    speaker: PendingTurn["speaker"],
    text: string,
    opts: { interrupted?: boolean } = {},
  ) {
    const trimmed = text.trim();
    if (!trimmed) return;

    this.pending.push({
      index: this.nextIndex++,
      speaker,
      text: trimmed,
      startMs: Date.now() - this.startedAt,
      endMs: null,
      interrupted: opts.interrupted ?? false,
      questionSpecId: speaker === "CANDIDATE" ? this.currentQuestionId : null,
    });

    if (this.pending.length >= FLUSH_BATCH_SIZE) void this.flush();
  }

  /**
   * Drains the buffer. Turns are put back on failure so a transient network
   * blip does not silently drop part of the interview.
   */
  async flush(force = false): Promise<void> {
    await this.pending.flush(
      (batch) => flushTurns(this.sessionId, batch, this.questionsAsked),
      force,
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseJob(metadata: string | undefined): InterviewJob | null {
  if (!metadata) return null;
  try {
    const parsed = jobSchema.safeParse(JSON.parse(metadata));
    if (!parsed.success) {
      console.error("[agent] invalid job metadata", parsed.error.issues);
      return null;
    }
    return parsed.data;
  } catch (error) {
    console.error("[agent] could not parse room metadata", error);
    return null;
  }
}

async function shutdown(ctx: JobContext, state: InterviewState, reason: string) {
  if (!state.beginShutdown()) return;

  state.markEnding(reason);
  await state.flush(true);

  // Closing the room emits room_finished. That webhook is the sole owner of
  // duration/recording finalization, evaluation, and recruiter notification.
  ctx.shutdown(reason);
}

cli.runApp(new WorkerOptions({ agent: fileURLToPath(import.meta.url) }));
