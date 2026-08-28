import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireOrg } from "@/server/auth";
import { Button, Card, EmptyState } from "@/components/ui";
import { RecommendationBadge, StatusBadge } from "@/components/status";
import { formatScore, scoreTone } from "@/lib/utils";
import { InviteActions } from "./invite-actions";
import { InterviewStatus, MemberRole } from "@prisma/client";
import { inviteTokenFromStorage } from "@/lib/tokens";
import { readTemplateSnapshot } from "@/server/template-snapshot";

export const dynamic = "force-dynamic";

export default async function CandidatesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const ctx = await requireOrg();
  const canManageInvites = ctx.role !== MemberRole.VIEWER;
  const normalizedStatus = status?.toUpperCase();
  const statusFilter = Object.values(InterviewStatus).includes(normalizedStatus as InterviewStatus)
    ? (normalizedStatus as InterviewStatus)
    : undefined;

  const sessions = await prisma.interviewSession.findMany({
    where: {
      organizationId: ctx.organization.id,
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      template: { select: { roleTitle: true } },
      report: { select: { overallScore: true, recommendation: true } },
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Candidates</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Every invite and its outcome.
          </p>
        </div>
        {canManageInvites && (
          <Link href="/dashboard/candidates/invite">
            <Button>Invite candidates</Button>
          </Link>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <FilterLink label="All" href="/dashboard/candidates" active={!status} />
        {["pending", "in_progress", "completed"].map((s) => (
          <FilterLink
            key={s}
            label={s.replace("_", " ")}
            href={`/dashboard/candidates?status=${s}`}
            active={status === s}
          />
        ))}
      </div>

      {sessions.length === 0 ? (
        <EmptyState
          title="No candidates here"
          description="Invite a candidate and their interview status will show up on this board."
          action={
            canManageInvites ? (
              <Link href="/dashboard/candidates/invite">
                <Button>Invite candidates</Button>
              </Link>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-800/50">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Candidate</th>
                  <th className="px-5 py-2.5 font-medium">Role</th>
                  <th className="px-5 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium">Verdict</th>
                  <th className="px-5 py-2.5 text-right font-medium">Score</th>
                  <th className="px-5 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {sessions.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3">
                      <Link href={`/dashboard/sessions/${s.id}`} className="block">
                        <span className="font-medium">{s.candidateName}</span>
                        <span className="block text-xs text-slate-500 dark:text-slate-400">
                          {s.candidateEmail}
                        </span>
                      </Link>
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-300">
                      {readTemplateSnapshot(s.templateSnapshot)?.roleTitle ?? s.template.roleTitle}
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge status={s.status} />
                    </td>
                    <td className="px-5 py-3">
                      <RecommendationBadge recommendation={s.report?.recommendation ?? null} />
                    </td>
                    <td
                      className={`px-5 py-3 text-right font-semibold tabular-nums ${scoreTone(s.report?.overallScore)}`}
                    >
                      {formatScore(s.report?.overallScore)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {canManageInvites && (
                        <InviteActions
                          sessionId={s.id}
                          token={inviteTokenFromStorage(s.token)}
                          status={s.status}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

function FilterLink({
  label,
  href,
  active,
}: {
  label: string;
  href: string;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      className={`rounded-full px-3 py-1 text-xs font-medium capitalize transition-colors ${
        active
          ? "bg-brand-600 text-white"
          : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
      }`}
    >
      {label}
    </Link>
  );
}
