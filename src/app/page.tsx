import Link from "next/link";
import { SignedIn, SignedOut } from "@clerk/nextjs";
import { Button } from "@/components/ui";

const STEPS = [
  {
    title: "Describe the role",
    body: "Paste a job description. The builder produces the competencies, question sequence, and a private scoring rubric for each question.",
  },
  {
    title: "Send the link",
    body: "Each candidate gets a tokenized invite. They take the interview whenever they want — no scheduling, no coordinator.",
  },
  {
    title: "Read the evidence",
    body: "Every score cites the transcript line that produced it. Radar profile, question-by-question breakdown, and a recommendation you can argue with.",
  },
];

export default function LandingPage() {
  return (
    <main className="min-h-dvh">
      <header className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <span className="flex items-center gap-2 font-semibold">
          <span className="flex size-7 items-center justify-center rounded-lg bg-brand-600 text-xs text-white">
            AI
          </span>
          Interviewer
        </span>
        <div className="flex items-center gap-3">
          {/* A signed-in visitor landing here needs a way out, not a second
              invitation to sign in. */}
          <SignedIn>
            <Link href="/dashboard">
              <Button size="sm">Go to dashboard</Button>
            </Link>
          </SignedIn>
          <SignedOut>
            <Link href="/sign-in">
              <Button variant="ghost" size="sm">
                Sign in
              </Button>
            </Link>
            <Link href="/sign-up">
              <Button size="sm">Get started</Button>
            </Link>
          </SignedOut>
        </div>
      </header>

      <section className="mx-auto max-w-3xl px-6 py-20 text-center">
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
          Structured first-round interviews, run by AI
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-slate-600 dark:text-slate-300">
          Every candidate gets the same questions, scored against the same rubric, with the
          transcript evidence attached. Screen a hundred people without a hundred calendar invites.
        </p>
        <div className="mt-8 flex justify-center gap-3">
          <SignedIn>
            <Link href="/dashboard">
              <Button size="lg">Open your dashboard</Button>
            </Link>
          </SignedIn>
          <SignedOut>
            <Link href="/sign-up">
              <Button size="lg">Start free</Button>
            </Link>
            <Link href="/sign-in">
              <Button size="lg" variant="outline">
                Sign in
              </Button>
            </Link>
          </SignedOut>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 pb-24">
        <div className="grid gap-8 sm:grid-cols-3">
          {STEPS.map((step, i) => (
            <div key={step.title}>
              <span className="flex size-8 items-center justify-center rounded-lg bg-brand-100 text-sm font-semibold text-brand-700 dark:bg-brand-900 dark:text-brand-100">
                {i + 1}
              </span>
              <h2 className="mt-4 text-base font-semibold">{step.title}</h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="border-t border-slate-200 px-6 py-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        AI evaluation is a decision aid. A human makes the hiring decision.
      </footer>
    </main>
  );
}
