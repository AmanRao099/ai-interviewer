import Link from "next/link";
import { InterviewBuilder } from "../builder";

export const dynamic = "force-dynamic";

export default function NewTemplatePage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link
          href="/dashboard/templates"
          className="text-sm text-slate-500 hover:underline dark:text-slate-400"
        >
          ← Interviews
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">New interview</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Paste a job description. Review what comes back before you publish it.
        </p>
      </div>

      <InterviewBuilder />
    </div>
  );
}
