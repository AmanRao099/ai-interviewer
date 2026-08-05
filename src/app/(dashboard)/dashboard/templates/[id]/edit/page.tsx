import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireOrg } from "@/server/auth";
import { InterviewBuilder } from "../../builder";
import type { SaveTemplateInput } from "@/server/actions/template";
import type { Competency } from "@/lib/ai/schemas";

export const dynamic = "force-dynamic";

export default async function EditTemplatePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireOrg();

  const template = await prisma.interviewTemplate.findFirst({
    where: { id, organizationId: ctx.organization.id },
    include: { questions: { orderBy: { order: "asc" } } },
  });

  if (!template) notFound();

  const existing: SaveTemplateInput & { id: string } = {
    id: template.id,
    title: template.title,
    roleTitle: template.roleTitle,
    department: template.department ?? undefined,
    jobDescription: template.jobDescription,
    seniority: template.seniority,
    durationMinutes: template.durationMinutes,
    requiredSkills: template.requiredSkills,
    niceToHave: template.niceToHave,
    focusAreas: [],
    status: template.status === "PUBLISHED" ? "PUBLISHED" : "DRAFT",
    systemPrompt: template.systemPrompt,
    greeting: template.greeting ?? undefined,
    closingRemark: template.closingRemark ?? undefined,
    voiceId: template.voiceId,
    language: template.language,
    allowFollowUps: template.allowFollowUps,
    maxFollowUpsPerQ: template.maxFollowUpsPerQ,
    interruptible: template.interruptible,
    recordVideo: template.recordVideo,
    competencies: parseCompetencies(template.competencies),
    questions: template.questions.map((q) => ({
      order: q.order,
      kind: q.kind,
      prompt: q.prompt,
      expectedRubric: q.expectedRubric,
      followUpHints: q.followUpHints,
      competencyKey: q.competencyKey ?? "general",
      weight: q.weight,
      timeBudgetSec: q.timeBudgetSec,
      required: q.required,
    })),
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          href="/dashboard/templates"
          className="text-sm text-slate-500 hover:underline dark:text-slate-400"
        >
          ← Interviews
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">{template.title}</h1>
      </div>

      <InterviewBuilder existing={existing} />
    </div>
  );
}

function parseCompetencies(value: unknown): Competency[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key : null;
    if (!key) return [];

    return [
      {
        key,
        label: typeof record.label === "string" ? record.label : key,
        description: typeof record.description === "string" ? record.description : "",
        weight: typeof record.weight === "number" ? record.weight : 1,
      },
    ];
  });
}
