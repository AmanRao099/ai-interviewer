import type { Metadata } from "next";
import Link from "next/link";
import {
  ACCESS_MESSAGES,
  resolveInterviewToken,
  toCandidateView,
} from "@/server/interview-access";
import { InterviewClient } from "./interview-client";

export const dynamic = "force-dynamic";

// Interview links must never be indexed or previewed by link unfurlers.
export const metadata: Metadata = {
  title: "Your interview",
  robots: { index: false, follow: false, nocache: true },
};

export default async function InterviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await resolveInterviewToken(token);

  if (!result.ok) {
    const message = ACCESS_MESSAGES[result.reason];
    return (
      <main className="flex min-h-dvh items-center justify-center px-6">
        <div className="max-w-md text-center">
          <div className="mx-auto mb-5 flex size-12 items-center justify-center rounded-full bg-slate-100 dark:bg-slate-800">
            <span className="text-xl" aria-hidden>
              {result.reason === "already_completed" ? "✓" : "!"}
            </span>
          </div>
          <h1 className="text-xl font-semibold">{message.title}</h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{message.body}</p>
          <Link
            href="/"
            className="mt-6 inline-block text-sm font-medium text-brand-600 hover:underline"
          >
            Learn about AI Video Interviewer
          </Link>
        </div>
      </main>
    );
  }

  return <InterviewClient token={token} session={toCandidateView(result.session)} />;
}
