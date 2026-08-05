import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireOrg } from "@/server/auth";
import { Badge, Button, Card, EmptyState } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  const ctx = await requireOrg();

  const templates = await prisma.interviewTemplate.findMany({
    where: { organizationId: ctx.organization.id, status: { not: "ARCHIVED" } },
    orderBy: { updatedAt: "desc" },
    include: {
      _count: { select: { questions: true, sessions: true } },
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Interviews</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Reusable question plans and scoring rubrics.
          </p>
        </div>
        <Link href="/dashboard/templates/new">
          <Button>New interview</Button>
        </Link>
      </div>

      {templates.length === 0 ? (
        <EmptyState
          title="No interviews yet"
          description="Paste a job description and the builder generates competencies, questions, and a private scoring rubric for each one."
          action={
            <Link href="/dashboard/templates/new">
              <Button>Create your first interview</Button>
            </Link>
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {templates.map((t) => (
            <Card key={t.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-3">
                <h2 className="text-sm font-semibold">{t.title}</h2>
                <Badge tone={t.status === "PUBLISHED" ? "success" : "neutral"}>
                  {t.status === "PUBLISHED" ? "Live" : "Draft"}
                </Badge>
              </div>

              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {t.roleTitle} · {t.seniority.toLowerCase()}
              </p>

              <div className="mt-4 flex flex-wrap gap-1.5">
                {t.requiredSkills.slice(0, 4).map((skill) => (
                  <span
                    key={skill}
                    className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                  >
                    {skill}
                  </span>
                ))}
                {t.requiredSkills.length > 4 && (
                  <span className="text-[11px] text-slate-400">
                    +{t.requiredSkills.length - 4}
                  </span>
                )}
              </div>

              <div className="mt-auto flex items-center justify-between pt-5 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  {t._count.questions} questions · {t.durationMinutes} min
                </span>
                <span>{t._count.sessions} sent</span>
              </div>

              <div className="mt-4 flex gap-2">
                <Link href={`/dashboard/candidates/invite?template=${t.id}`} className="flex-1">
                  <Button size="sm" className="w-full">
                    Invite
                  </Button>
                </Link>
                <Link href={`/dashboard/templates/${t.id}/edit`}>
                  <Button size="sm" variant="outline">
                    Edit
                  </Button>
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
