/**
 * Mirror of `RoomJobContext` in ../src/lib/livekit.ts. Duplicated rather than
 * imported because the agent is a standalone process with its own tsconfig and
 * dependency tree — importing across the boundary would drag Next.js and
 * Prisma into the worker.
 *
 * Keep the two in sync; the shape is validated at runtime by `jobSchema`.
 */
import { z } from "zod";

export const questionSchema = z.object({
  id: z.string(),
  order: z.number().int(),
  kind: z.string(),
  prompt: z.string(),
  followUpHints: z.array(z.string()).default([]),
  timeBudgetSec: z.number().int(),
  required: z.boolean(),
});

export const jobSchema = z.object({
  sessionId: z.string(),
  roomSid: z.string(),
  jobId: z.string(),
  sessionStartedAt: z.number(),
  templateId: z.string(),
  nextTranscriptIndex: z.number().int().min(0).default(0),
  candidateName: z.string(),
  roleTitle: z.string(),
  jobDescription: z.string(),
  requiredSkills: z.array(z.string()).default([]),
  competencies: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        description: z.string().optional(),
      }),
    )
    .default([]),
  systemPrompt: z.string(),
  greeting: z.string().nullable().optional(),
  closingRemark: z.string().nullable().optional(),
  voiceId: z.string().default("alloy"),
  language: z.string().default("en-US"),
  durationMinutes: z.number().int(),
  maxDurationMinutes: z.number().int(),
  allowFollowUps: z.boolean().default(true),
  maxFollowUpsPerQ: z.number().int().default(2),
  interruptible: z.boolean().default(true),
  questions: z.array(questionSchema).min(1),
});

export type InterviewJob = z.infer<typeof jobSchema>;
export type InterviewQuestion = z.infer<typeof questionSchema>;

export type TurnSpeaker = "AGENT" | "CANDIDATE" | "SYSTEM";

export interface PendingTurn {
  index: number;
  speaker: TurnSpeaker;
  text: string;
  startMs: number;
  endMs?: number | null;
  interrupted?: boolean;
  questionSpecId?: string | null;
}
