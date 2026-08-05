import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireOrg } from "@/server/auth";
import { getQuota } from "@/server/quota";
import { Button, EmptyState } from "@/components/ui";
import { InviteForm } from "./invite-form";

export const dynamic = "force-dynamic";

export default async function InvitePage({
  searchParams,
}: {
  searchParams: Promise<{ template?: string }>;
}) {
  const { template } = await searchParams;
  const ctx = await requireOrg();

  const [templates, quota] = await Promise.all([
    prisma.interviewTemplate.findMany({
      where: { organizationId: ctx.organization.id, status: "PUBLISHED" },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        title: true,
        roleTitle: true,
        durationMinutes: true,
        _count: { select: { questions: true } },
      },
    }),
    getQuota(ctx.organization.id),
  ]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          href="/dashboard/candidates"
          className="text-sm text-slate-500 hover:underline dark:text-slate-400"
        >
          ← Candidates
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Invite candidates</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {quota.remaining} of {quota.limit} interviews left this month.
        </p>
      </div>

      {templates.length === 0 ? (
        <EmptyState
          title="Publish an interview first"
          description="You can only invite candidates to a published interview. Drafts are not sendable."
          action={
            <Link href="/dashboard/templates/new">
              <Button>Create an interview</Button>
            </Link>
          }
        />
      ) : (
        <InviteForm
          defaultTemplateId={template}
          templates={templates.map((t) => ({
            id: t.id,
            title: t.title,
            roleTitle: t.roleTitle,
            durationMinutes: t.durationMinutes,
            questionCount: t._count.questions,
          }))}
        />
      )}
    </div>
  );
}
