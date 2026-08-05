import { CreateOrganization } from "@clerk/nextjs";

export const dynamic = "force-dynamic";

/**
 * Landing spot when a signed-in user has no active organization. Every domain
 * record hangs off an Organization, so there is nothing meaningful to show
 * until one exists.
 */
export default function OnboardingPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 py-12">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">Create your workspace</h1>
        <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
          Interviews, candidates, and reports all live inside an organization. Create one to get
          started, or ask a teammate to invite you to theirs.
        </p>
      </div>
      <CreateOrganization afterCreateOrganizationUrl="/dashboard" hideSlug={false} />
    </main>
  );
}
