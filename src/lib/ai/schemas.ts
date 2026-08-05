import { z } from "zod";

/**
 * Single source of truth for every structured LLM output in the product.
 * These are handed to `generateObject`, so keep descriptions instructive —
 * the model reads them as part of the schema contract.
 */

const score = z
  .number()
  .min(1)
  .max(10)
  .describe("Score from 1 (poor) to 10 (exceptional), one decimal allowed");

export const questionKindEnum = z.enum([
  "INTRODUCTION",
  "TECHNICAL",
  "BEHAVIORAL",
  "SITUATIONAL",
  "SYSTEM_DESIGN",
  "CULTURE_FIT",
  "CLOSING",
]);

export const recommendationEnum = z.enum([
  "STRONG_HIRE",
  "HIRE",
  "HOLD",
  "PASS",
  "STRONG_PASS",
]);

// ---------------------------------------------------------------------------
// 1. Interview Builder: job description -> competencies + question plan
// ---------------------------------------------------------------------------

export const competencySchema = z.object({
  key: z
    .string()
    .regex(/^[a-z0-9_]+$/)
    .describe("snake_case stable identifier, e.g. system_design"),
  label: z.string().describe("Human label shown on the radar chart axis"),
  description: z.string().describe("What competent performance looks like"),
  weight: z
    .number()
    .min(0.1)
    .max(3)
    .describe("Relative importance for this role; 1 is baseline"),
});

export const generatedQuestionSchema = z.object({
  order: z.number().int().min(1),
  kind: questionKindEnum,
  prompt: z
    .string()
    .describe("The question spoken aloud. Conversational, one idea, no preamble."),
  expectedRubric: z
    .string()
    .describe(
      "What a 10/10 answer contains: concrete signals, terminology, and trade-offs. Never spoken to the candidate.",
    ),
  followUpHints: z
    .array(z.string())
    .max(3)
    .describe("Probes to deepen a thin answer"),
  competencyKey: z.string().describe("Must match one competency key above"),
  weight: z.number().min(0.1).max(3).default(1),
  timeBudgetSec: z.number().int().min(45).max(600),
});

export const rubricPlanSchema = z.object({
  title: z.string().describe("Short internal name for this interview template"),
  greeting: z
    .string()
    .describe("First thing the AI interviewer says. Warm, <=2 sentences, uses the candidate's name placeholder {{candidateName}}."),
  closingRemark: z.string().describe("How the interviewer wraps up"),
  systemPrompt: z
    .string()
    .describe(
      "Persona and conduct rules for the realtime voice agent. Second person. Includes tone, pacing, and the rule to never reveal rubrics or scores.",
    ),
  competencies: z.array(competencySchema).min(3).max(6),
  questions: z.array(generatedQuestionSchema).min(3).max(12),
});

export type RubricPlan = z.infer<typeof rubricPlanSchema>;
export type Competency = z.infer<typeof competencySchema>;

// ---------------------------------------------------------------------------
// 2. Evaluation: transcript -> structured report
// ---------------------------------------------------------------------------

export const questionEvaluationSchema = z.object({
  order: z.number().int().min(1),
  questionText: z.string(),
  candidateAnswer: z
    .string()
    .describe("Faithful condensation of what the candidate actually said. Do not invent content."),
  score,
  rationale: z
    .string()
    .describe("2-4 sentences tying the answer to the rubric. Cite what was present and what was missing."),
  evidenceQuotes: z
    .array(z.string())
    .max(3)
    .describe("Verbatim candidate quotes from the transcript that justify the score"),
  answered: z
    .boolean()
    .describe("false if the question was never asked or the candidate did not respond"),
});

export const competencyScoreSchema = z.object({
  key: z.string(),
  label: z.string(),
  score,
  weight: z.number(),
  rationale: z.string().describe("One sentence"),
});

export const evaluationSchema = z.object({
  overallScore: score.describe("Weighted roll-up of the competency scores"),
  communicationScore: score,
  technicalScore: score,
  problemSolvingScore: score,
  cultureFitScore: score,
  confidenceScore: score.describe("Poise and conviction in delivery, not correctness"),

  recommendation: recommendationEnum,
  modelConfidence: z
    .number()
    .min(0)
    .max(1)
    .describe("How confident you are in this recommendation given transcript quality and coverage"),

  summary: z
    .string()
    .describe("3-5 sentence hiring-manager summary. Specific, no filler, no restating the job description."),
  strengths: z.array(z.string()).min(1).max(5).describe("Evidence-backed, concrete"),
  improvements: z.array(z.string()).min(1).max(5),
  redFlags: z
    .array(z.string())
    .max(5)
    .describe("Empty array if none. Only substantive concerns, never speculation about the person."),
  suggestedFollowUps: z
    .array(z.string())
    .max(5)
    .describe("Questions a human interviewer should ask in the next round"),

  competencyScores: z.array(competencyScoreSchema).min(1),
  questionEvaluations: z.array(questionEvaluationSchema),
});

export type Evaluation = z.infer<typeof evaluationSchema>;
export type QuestionEvaluationOutput = z.infer<typeof questionEvaluationSchema>;

// ---------------------------------------------------------------------------
// 3. Transport payloads (client <-> server)
// ---------------------------------------------------------------------------

/** Fallback buffer flushed by the browser if the realtime pipeline drops. */
export const transcriptBufferSchema = z.object({
  turns: z
    .array(
      z.object({
        speaker: z.enum(["AGENT", "CANDIDATE", "SYSTEM"]),
        text: z.string().max(8000),
        startMs: z.number().int().min(0),
        endMs: z.number().int().min(0).optional(),
        interrupted: z.boolean().optional(),
      }),
    )
    .max(500),
  reason: z.enum(["disconnect", "heartbeat", "complete"]),
});

export const integrityFlagSchema = z.object({
  kind: z.enum([
    "MULTIPLE_FACES",
    "NO_FACE_DETECTED",
    "TAB_BLUR",
    "PASTED_TEXT",
    "LONG_SILENCE",
    "SECOND_VOICE",
    "DEVICE_CHANGED",
  ]),
  atMs: z.number().int().min(0),
  detail: z.string().max(300).optional(),
  severity: z.number().int().min(1).max(3).default(1),
});

export const joinRequestSchema = z.object({
  consent: z.literal(true, {
    errorMap: () => ({ message: "Recording consent is required to join" }),
  }),
  deviceCheck: z.object({
    camera: z.boolean(),
    microphone: z.boolean(),
    speakerTested: z.boolean(),
  }),
});
