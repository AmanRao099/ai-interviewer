import Link from "next/link";
import { InterviewStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrg } from "@/server/auth";
import { Button, Card, CardBody, EmptyState } from "@/components/ui";
import { RecommendationBadge, StatusBadge } from "@/components/status";
import { formatScore, scoreTone } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const ctx = await requireOrg();
  const orgId = ctx.organization.id;

  const [counts, avg, recent, templateCount] = await Promise.all([
    prisma.interviewSession.groupBy({
      by: ["status"],
      where: { organizationId: orgId },
      _count: true,
    }),
    prisma.evaluationReport.aggregate({
      where: { session: { organizationId: orgId }, status: "READY" },
      _avg: { overallScore: true },
    }),
    prisma.interviewSession.findMany({
      where: { organizationId: orgId },
      orderBy: { createdAt: "desc" },
      take: 8,
      include: {
        template: { select: { roleTitle: true } },
        report: { select: { overallScore: true, recommendation: true, status: true } },
      },
    }),
    prisma.interviewTemplate.count({ where: { organizationId: orgId, status: "PUBLISHED" } }),
  ]);

  const byStatus = new Map(counts.map((c) => [c.status, c._count]));
  const total = counts.reduce((sum, c) => sum + c._count, 0);
  const completed = byStatus.get(InterviewStatus.COMPLETED) ?? 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Overview</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {ctx.organization.name}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard/templates/new">
            <Button variant="outline">New interview</Button>
          </Link>
          <Link href="/dashboard/candidates/invite">
            <Button>Invite candidates</Button>
          </Link>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Interviews sent" value={total} />
        <Stat label="Completed" value={completed} hint={total > 0 ? `${Math.round((completed / total) * 100)}% completion` : undefined} />
        <Stat label="In progress" value={byStatus.get(InterviewStatus.IN_PROGRESS) ?? 0} />
        <Stat
          label="Average score"
          value={formatScore(avg._avg.overallScore)}
          tone={scoreTone(avg._avg.overallScore)}
        />
      </div>

      <section>
        <h2 className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-300">
          Recent activity
        </h2>

        {recent.length === 0 ? (
          <EmptyState
            title={templateCount === 0 ? "Build your first interview" : "No candidates yet"}
            description={
              templateCount === 0
                ? "Paste a job description and we'll generate the competencies, questions, and scoring rubric."
                : "Invite a candidate and their interview will appear here."
            }
            action={
              <Link href={templateCount === 0 ? "/dashboard/templates/new" : "/dashboard/candidates/invite"}>
                <Button>{templateCount === 0 ? "Create interview" : "Invite candidates"}</Button>
              </Link>
            }
          />
        ) : (
          <Card>
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {recent.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/dashboard/sessions/${s.id}`}
                    className="flex flex-wrap items-center gap-4 px-5 py-3.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{s.candidateName}</p>
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                        {s.template.roleTitle} · {s.candidateEmail}
                      </p>
                    </div>
                    <StatusBadge status={s.status} />
                    <RecommendationBadge recommendation={s.report?.recommendation ?? null} />
                    <span
                      className={`w-10 text-right text-sm font-semibold tabular-nums ${scoreTone(s.report?.overallScore)}`}
                    >
                      {formatScore(s.report?.overallScore)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number | string;
  hint?: string;
  tone?: string;
}) {
  return (
    <Card>
      <CardBody>
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {label}
        </p>
        <p className={`mt-1.5 text-2xl font-semibold tabular-nums ${tone ?? ""}`}>{value}</p>
        {hint && <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
      </CardBody>
    </Card>
  );
}
