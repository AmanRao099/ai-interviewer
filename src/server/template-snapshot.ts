import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";

const snapshotQuestionSchema = z.object({
  id: z.string(),
  order: z.number().int(),
  kind: z.string(),
  prompt: z.string(),
  expectedRubric: z.string(),
  followUpHints: z.array(z.string()),
  competencyKey: z.string().nullable(),
  weight: z.number(),
  timeBudgetSec: z.number().int(),
  required: z.boolean(),
});

export const templateSnapshotSchema = z.object({
  version: z.literal(1),
  templateId: z.string(),
  roleTitle: z.string(),
  seniority: z.string(),
  jobDescription: z.string(),
  requiredSkills: z.array(z.string()),
  competencies: z.custom<Prisma.JsonValue>(),
  systemPrompt: z.string(),
  greeting: z.string().nullable(),
  closingRemark: z.string().nullable(),
  voiceId: z.string(),
  language: z.string(),
  durationMinutes: z.number().int(),
  maxDurationMinutes: z.number().int(),
  allowFollowUps: z.boolean(),
  maxFollowUpsPerQ: z.number().int(),
  interruptible: z.boolean(),
  recordVideo: z.boolean(),
  questions: z.array(snapshotQuestionSchema),
});

export type TemplateSnapshot = z.infer<typeof templateSnapshotSchema>;

type TemplateWithQuestions = {
  id: string;
  roleTitle: string;
  seniority: string;
  jobDescription: string;
  requiredSkills: string[];
  competencies: Prisma.JsonValue;
  systemPrompt: string;
  greeting: string | null;
  closingRemark: string | null;
  voiceId: string;
  language: string;
  durationMinutes: number;
  maxDurationMinutes: number;
  allowFollowUps: boolean;
  maxFollowUpsPerQ: number;
  interruptible: boolean;
  recordVideo: boolean;
  questions: Array<{
    id: string;
    order: number;
    kind: string;
    prompt: string;
    expectedRubric: string;
    followUpHints: string[];
    competencyKey: string | null;
    weight: number;
    timeBudgetSec: number;
    required: boolean;
  }>;
};

export function snapshotTemplate(template: TemplateWithQuestions): TemplateSnapshot {
  return {
    version: 1,
    templateId: template.id,
    roleTitle: template.roleTitle,
    seniority: template.seniority,
    jobDescription: template.jobDescription,
    requiredSkills: template.requiredSkills,
    competencies: template.competencies,
    systemPrompt: template.systemPrompt,
    greeting: template.greeting,
    closingRemark: template.closingRemark,
    voiceId: template.voiceId,
    language: template.language,
    durationMinutes: template.durationMinutes,
    maxDurationMinutes: template.maxDurationMinutes,
    allowFollowUps: template.allowFollowUps,
    maxFollowUpsPerQ: template.maxFollowUpsPerQ,
    interruptible: template.interruptible,
    recordVideo: template.recordVideo,
    questions: template.questions.map((question) => ({ ...question })),
  };
}

export function readTemplateSnapshot(value: Prisma.JsonValue | null): TemplateSnapshot | null {
  const parsed = templateSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
