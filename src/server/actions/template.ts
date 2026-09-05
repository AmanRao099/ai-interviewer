"use server";

import { MemberRole, TemplateStatus, type SeniorityLevel } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { assertRole, requireOrg } from "@/server/auth";
import { generateRubricPlan } from "@/lib/ai/rubric";
import { questionKindEnum, type RubricPlan } from "@/lib/ai/schemas";
import { actionError, actionOk, type ActionResult } from "@/server/result";
import { consumeRateLimit } from "@/server/rate-limit";
import { entityId } from "@/lib/validation";

const seniorityEnum = z.enum(["INTERN", "JUNIOR", "MID", "SENIOR", "STAFF", "PRINCIPAL"]);

const draftInput = z.object({
  roleTitle: z.string().min(2).max(120),
  department: z.string().max(120).optional(),
  jobDescription: z.string().min(80, "Paste a fuller job description — at least a paragraph").max(20_000),
  seniority: seniorityEnum.default("MID"),
  durationMinutes: z.coerce.number().int().min(5).max(60).default(20),
  requiredSkills: z
    .array(z.string().min(1))
    .max(50, "Use at most 50 required skills")
    .default([]),
  focusAreas: z.array(z.string().min(1)).max(10).default([]),
  questionCount: z.coerce.number().int().min(3).max(12).optional(),
});

export type DraftTemplateInput = z.infer<typeof draftInput>;

/**
 * Interview Builder step 1: job description in, full rubric out.
 * Returns the plan WITHOUT persisting so the recruiter can edit before saving.
 */
export async function draftTemplateFromJobDescription(
  raw: DraftTemplateInput,
): Promise<ActionResult<RubricPlan>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const parsed = draftInput.safeParse(raw);
  if (!parsed.success) return actionError(parsed.error.issues[0]?.message ?? "Invalid input");

  try { await consumeRateLimit("rubric", ctx.organization.id, 5); } catch { return actionError("Too many requests. Please try again shortly."); }
  try {
    const plan = await generateRubricPlan({
      roleTitle: parsed.data.roleTitle,
      jobDescription: parsed.data.jobDescription,
      seniority: parsed.data.seniority,
      durationMinutes: parsed.data.durationMinutes,
      requiredSkills: parsed.data.requiredSkills,
      focusAreas: parsed.data.focusAreas,
      questionCount: parsed.data.questionCount,
    });
    return actionOk(plan);
  } catch (error) {
    console.error("[rubric] generation failed", error);
    return actionError("Rubric generation failed. Please try again.");
  }
}

const saveInput = draftInput.extend({
  id: entityId.optional(),
  title: z.string().min(2).max(160),
  status: z.enum(["DRAFT", "PUBLISHED"]).default("DRAFT"),
  systemPrompt: z.string().min(20).max(20_000),
  greeting: z.string().max(2000).optional(),
  closingRemark: z.string().max(2000).optional(),
  voiceId: z.string().default("alloy"),
  language: z.string().default("en-US"),
  allowFollowUps: z.boolean().default(true),
  maxFollowUpsPerQ: z.coerce.number().int().min(0).max(4).default(2),
  interruptible: z.boolean().default(true),
  recordVideo: z.boolean().default(true),
  niceToHave: z.array(z.string()).max(20).default([]),
  competencies: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        description: z.string(),
        weight: z.number().min(0.1).max(3),
      }),
    )
    .min(1),
  questions: z
    .array(
      z.object({
        order: z.number().int().min(1),
        kind: questionKindEnum,
        prompt: z.string().min(5).max(2000),
        expectedRubric: z.string().min(5).max(4000),
        followUpHints: z.array(z.string()).max(3).default([]),
        competencyKey: z.string(),
        weight: z.number().min(0.1).max(3).default(1),
        timeBudgetSec: z.number().int().min(45).max(600),
        required: z.boolean().default(true),
      }),
    )
    .min(1),
});

export type SaveTemplateInput = z.infer<typeof saveInput>;

/** Creates or replaces a template. Questions are replaced wholesale — simpler
 *  and safe because past sessions keep their own snapshot via QuestionEvaluation. */
export async function saveTemplate(
  raw: SaveTemplateInput,
): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const parsed = saveInput.safeParse(raw);
  if (!parsed.success) return actionError(parsed.error.issues[0]?.message ?? "Invalid input");
  const input = parsed.data;
  if (new Set(input.competencies.map((c) => c.key)).size !== input.competencies.length) return actionError("Competency keys must be unique.");
  if (input.questions.some((q) => !input.competencies.some((c) => c.key === q.competencyKey))) return actionError("Every question must use a defined competency.");

  const scalars = {
    organizationId: ctx.organization.id,
    authorId: ctx.user.id,
    title: input.title,
    roleTitle: input.roleTitle,
    department: input.department ?? null,
    seniority: input.seniority as SeniorityLevel,
    status: input.status as TemplateStatus,
    jobDescription: input.jobDescription,
    requiredSkills: input.requiredSkills,
    niceToHave: input.niceToHave,
    durationMinutes: input.durationMinutes,
    maxDurationMinutes: Math.ceil(input.durationMinutes * 1.5),
    systemPrompt: input.systemPrompt,
    greeting: input.greeting ?? null,
    closingRemark: input.closingRemark ?? null,
    voiceId: input.voiceId,
    language: input.language,
    allowFollowUps: input.allowFollowUps,
    maxFollowUpsPerQ: input.maxFollowUpsPerQ,
    interruptible: input.interruptible,
    recordVideo: input.recordVideo,
    competencies: input.competencies,
  };

  const questionRows = input.questions
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((q, i) => ({
      order: i + 1,
      kind: q.kind,
      prompt: q.prompt,
      expectedRubric: q.expectedRubric,
      followUpHints: q.followUpHints,
      competencyKey: q.competencyKey,
      weight: q.weight,
      timeBudgetSec: q.timeBudgetSec,
      required: q.required,
    }));

  const id = await prisma.$transaction(async (tx) => {
    if (input.id) {
      await tx.$queryRaw`SELECT "id" FROM "InterviewTemplate" WHERE "id" = ${input.id} AND "organizationId" = ${ctx.organization.id} FOR UPDATE`;
      // Ownership check inside the transaction: never trust the id from the client.
      const owned = await tx.interviewTemplate.findFirst({
        where: { id: input.id, organizationId: ctx.organization.id },
        select: { id: true },
      });
      if (!owned) throw new Error("Template not found");

      await tx.questionSpec.deleteMany({ where: { templateId: input.id } });
      await tx.interviewTemplate.update({ where: { id: input.id }, data: scalars });
      await tx.questionSpec.createMany({
        data: questionRows.map((q) => ({ ...q, templateId: input.id! })),
      });
      return input.id;
    }

    const created = await tx.interviewTemplate.create({ data: scalars });
    await tx.questionSpec.createMany({
      data: questionRows.map((q) => ({ ...q, templateId: created.id })),
    });
    return created.id;
  });

  revalidatePath("/dashboard/templates");
  return actionOk({ id });
}

export async function publishTemplate(id: string): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.RECRUITER);

  const result = await prisma.interviewTemplate.updateMany({
    where: { id, organizationId: ctx.organization.id },
    data: { status: TemplateStatus.PUBLISHED },
  });
  if (result.count === 0) return actionError("Template not found");

  revalidatePath("/dashboard/templates");
  return actionOk(null);
}

export async function archiveTemplate(id: string): Promise<ActionResult<null>> {
  const ctx = await requireOrg();
  assertRole(ctx, MemberRole.ADMIN);

  const result = await prisma.interviewTemplate.updateMany({
    where: { id, organizationId: ctx.organization.id },
    data: { status: TemplateStatus.ARCHIVED },
  });
  if (result.count === 0) return actionError("Template not found");

  revalidatePath("/dashboard/templates");
  return actionOk(null);
}
