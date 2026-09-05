import { fileURLToPath } from "node:url";
import {
  cli,
  defineAgent,
  llm,
  voice,
  WorkerOptions,
  type JobContext,
} from "@livekit/agents";
import { z } from "zod";

import { fetchAgentConfig, finalizeTranscript, flushTurns } from "./api.js";
import { createRealtimeModel, voiceProvider } from "./model.js";
import { buildInstructions } from "./prompt.js";
import { type InterviewJob, type PendingTurn } from "./types.js";
import { ShutdownGate } from "./shutdown-gate.js";
import { FlushQueue } from "./flush-queue.js";
import { QuestionTimeline } from "./question-timeline.js";
import { InputTurnClock } from "./input-turn-clock.js";

/**
 * LiveKit realtime interview agent (@livekit/agents v1).
 *
 * One worker process serves many concurrent rooms; LiveKit dispatches a job per
 * room. Room metadata contains public identifiers only. Private configuration
 * is retrieved through the authenticated internal API; no direct DB access.
 *
 * Pipeline: Speech-to-speech. Barge-in, VAD and turn detection happen inside the model.
 */

const FLUSH_INTERVAL_MS = 2_000;
const FLUSH_BATCH_SIZE = 1;

export default defineAgent({
  entry: async (ctx: JobContext) => {
    await ctx.connect();
    console.log(`[agent] connected to room ${ctx.room.name}`);

    const metadata = z.object({ sessionId: z.string(), configVersion: z.literal(1) }).strict()
      .safeParse(JSON.parse(ctx.room.metadata || "{}"));
    if (!metadata.success) { ctx.shutdown("invalid_room_metadata"); return; }
    const participant = await ctx.waitForParticipant(`candidate-${metadata.data.sessionId}`);
    const roomSid = await ctx.room.getSid();
    if (!roomSid) { ctx.shutdown("missing_room_sid"); return; }
    const job = await fetchAgentConfig(metadata.data.sessionId, ctx.room.name!, roomSid, ctx.job.id);

    const state = new InterviewState(job);

    const instructions = buildInstructions(job);
    const model = createRealtimeModel(job, instructions);
    console.log(`[agent] voice provider: ${voiceProvider()}`);

    const agent = new voice.Agent({
      instructions,
      tools: {
        advance_question: llm.tool({
          description:
            "Call before each new planned question; never for follow-ups or repeats.",
          parameters: z.object({
            order: z
              .number()
              .int()
              .describe("Question order from the plan"),
          }),
          execute: async ({ order }) => {
            if (!state.markQuestionAsked(order)) {
              return "Unknown question order. Use an order from the question plan.";
            }
            return `Current question: ${order}.`;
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
    const inputClock = new InputTurnClock();
    // Gemini supplies the original timestamp on ChatMessage. OpenAI emits
    // speech-start separately, so retain it until that input item is finalized.
    if (voiceProvider() === "openai") {
      session.on(voice.AgentSessionEventTypes.UserStateChanged, (ev) => {
        if (ev.newState === "speaking") inputClock.start(ev.createdAt);
      });
      session.on(voice.AgentSessionEventTypes.UserInputTranscribed, (ev) => {
        if (!ev.itemId) return;
        inputClock.transcribed(ev.itemId, ev.createdAt);
        if (ev.isFinal && !ev.transcript.trim()) inputClock.take(ev.itemId);
      });
    }

    // --- Transcript capture ------------------------------------------------
    // Both sides are recorded with millisecond offsets from session start, so
    // the recruiter UI can scrub the recording from any line of transcript.
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (!(item instanceof llm.ChatMessage)) return;

      const text = item.textContent?.trim();
      if (!text) return;

      if (item.role === "user") {
        state.addTurn("CANDIDATE", text, {
          interrupted: false,
          createdAt: inputClock.take(item.id) ?? item.createdAt,
        });
      } else if (item.role === "assistant") {
        state.addTurn("AGENT", text, { interrupted: item.interrupted, createdAt: item.createdAt });
      }
    });

    session.on(voice.AgentSessionEventTypes.Error, (ev) => {
      console.error("[agent] session error", ev.error);
    });

    session.on(voice.AgentSessionEventTypes.Close, () => {
      void shutdown(ctx, state, state.endReason ?? "session_closed");
    });

    await session.start({
      agent,
      room: ctx.room,
      inputOptions: {
        // A browser refresh must not close the agent; our explicit 30-second
        // grace timer owns reconnect behavior.
        closeOnDisconnect: false,
        // Agent-initiated completion must close the room so room_finished is
        // emitted immediately and the candidate is disconnected cleanly.
        deleteRoomOnClose: true,
      },
    });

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
    }, Math.max(1, job.sessionStartedAt + job.maxDurationMinutes * 60_000 - Date.now()));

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
      await session.close().catch(() => {});
      await state.flush(true);
      if (state.isFlushed) await finalizeTranscript(job.sessionId, job.roomSid, job.jobId);
      // Provider-reported usage only: no transcript, audio, or credentials.
      console.log("[agent] session usage", JSON.stringify(session.usage));
    });
  },
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

class InterviewState {
  private readonly startedAt: number;
  private readonly pending = new FlushQueue<PendingTurn>();
  private nextIndex: number;
  private readonly questionTimeline = new QuestionTimeline();
  private questionsAsked = 0;
  private ending: string | null = null;
  private readonly shutdownGate = new ShutdownGate();

  constructor(private readonly job: InterviewJob) {
    this.startedAt = job.sessionStartedAt;
    this.nextIndex = job.nextTranscriptIndex;
  }

  get sessionId() {
    return this.job.sessionId;
  }

  get isFlushed() { return this.pending.length === 0; }

  get endReason() {
    return this.ending;
  }

  markQuestionAsked(order: number) {
    const question = this.job.questions.find((q) => q.order === order);
    if (!question) return false;
    this.questionTimeline.mark(question.id, Date.now());
    this.questionsAsked = Math.max(this.questionsAsked, order);
    return true;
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
    opts: { interrupted?: boolean; createdAt?: number } = {},
  ) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const createdAt = opts.createdAt ?? Date.now();

    this.pending.push({
      index: this.nextIndex++,
      speaker,
      text: trimmed,
      startMs: Math.max(0, Math.floor(createdAt - this.startedAt)),
      endMs: null,
      interrupted: opts.interrupted ?? false,
      questionSpecId: speaker === "CANDIDATE" ? this.questionTimeline.questionAt(createdAt) : null,
    });

    if (this.pending.length >= FLUSH_BATCH_SIZE) void this.flush();
  }

  /**
   * Drains the buffer. Turns are put back on failure so a transient network
   * blip does not silently drop part of the interview.
   */
  async flush(force = false): Promise<void> {
    await this.pending.flush(
      (batch) => flushTurns(this.sessionId, batch, this.questionsAsked, this.job.roomSid, this.job.jobId),
      force,
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function shutdown(ctx: JobContext, state: InterviewState, reason: string) {
  if (!state.beginShutdown()) return;

  state.markEnding(reason);
  await state.flush(true);

  // Closing the room emits room_finished. That webhook is the sole owner of
  // duration/recording finalization, evaluation, and recruiter notification.
  ctx.shutdown(reason);
}

cli.runApp(new WorkerOptions({ agent: fileURLToPath(import.meta.url) }));
