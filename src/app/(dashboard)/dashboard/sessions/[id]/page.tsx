import Link from "next/link";
import { notFound } from "next/navigation";
import { EvaluationStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canEvaluate, hasRole } from "@/lib/access-policy";
import { requireOrg } from "@/server/auth";
import { Badge, Card, CardBody, CardHeader, CardTitle } from "@/components/ui";
import { RecommendationBadge, StatusBadge } from "@/components/status";
import { CompetencyRadar } from "@/components/charts/competency-radar";
import { formatDuration, formatScore, scoreTone } from "@/lib/utils";
import { Playback, SeekLink } from "./playback";
import { readTemplateSnapshot } from "@/server/template-snapshot";
import { SessionEvaluateButton } from "./session-evaluate-button";

export const dynamic = "force-dynamic";

export default async function SessionReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const ctx = await requireOrg();

  const session = await prisma.interviewSession.findFirst({
    where: { id, organizationId: ctx.organization.id },
    include: {
      template: { select: { roleTitle: true, seniority: true, durationMinutes: true } },
      candidate: { select: { resumeUrl: true, linkedinUrl: true, phone: true } },
      turns: { orderBy: [{ startMs: "asc" }, { index: "asc" }] },
      integrityFlags: { orderBy: { atMs: "asc" } },
      report: {
        include: {
          questionEvaluations: { orderBy: { order: "asc" } },
          reviews: { include: { user: { select: { name: true, email: true } } } },
        },
      },
    },
  });

  if (!session) notFound();

  const report = session.report;
  const evaluationAllowed = canEvaluate(session) && Boolean(session.transcriptFinalizedAt) && hasRole(ctx.role, "RECRUITER") && report?.status !== "RUNNING" && report?.status !== "READY";
  const interview = readTemplateSnapshot(session.templateSnapshot);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            href="/dashboard/candidates"
            className="text-sm text-slate-500 hover:underline dark:text-slate-400"
          >
            ← All candidates
          </Link>
          <h1 className="mt-1 text-2xl font-semibold">{session.candidateName}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {interview?.roleTitle ?? session.template.roleTitle} · {session.candidateEmail}
            {session.durationSec ? ` · ${formatDuration(session.durationSec * 1000)}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {evaluationAllowed && (
            <SessionEvaluateButton
              sessionId={session.id}
              label={
                report?.status === EvaluationStatus.READY
                  ? "Re-evaluate"
                  : report?.status === EvaluationStatus.FAILED
                    ? "Retry Evaluation"
                    : "Run Evaluation"
              }
              variant={report?.status === EvaluationStatus.READY ? "secondary" : "primary"}
            />
          )}
          <StatusBadge status={session.status} />
          <RecommendationBadge recommendation={report?.recommendation ?? null} />
        </div>
      </div>

      {/* --- Not-yet-ready / non-completed states get an honest explanation --- */}
      {!report || report.status !== EvaluationStatus.READY ? (
        <div className="space-y-6">
          <Card>
            <CardBody className="py-12 text-center">
              <h2 className="text-base font-semibold">
                {report?.status === EvaluationStatus.FAILED
                  ? "Evaluation could not be completed"
                  : session.status === "PENDING"
                    ? "Waiting for the candidate"
                    : session.status === "ABANDONED"
                      ? "Interview abandoned"
                      : session.status === "EXPIRED"
                        ? "Interview link expired"
                        : "Evaluation in progress"}
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
                {report?.failureReason ??
                  (session.status === "PENDING"
                    ? "This candidate hasn't started their interview yet."
                    : session.status === "ABANDONED"
                      ? "The candidate left the interview before completing it."
                      : session.status === "EXPIRED"
                        ? "This candidate's interview link expired before they joined."
                        : "The transcript is being analysed. This usually takes under a minute.")}
              </p>
              {evaluationAllowed && (
                <div className="mt-6 flex justify-center">
                  <SessionEvaluateButton
                    sessionId={session.id}
                    label={
                      report?.status === EvaluationStatus.FAILED
                        ? "Retry Evaluation"
                        : "Run Evaluation Now"
                    }
                  />
                </div>
              )}
            </CardBody>
          </Card>

          {session.turns.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Partial transcript</CardTitle>
              </CardHeader>
              <CardBody>
                <Playback
                  recordingUrl={
                    session.recordingObjectKey ? `/api/recordings/${session.id}` : null
                  }
                  turns={session.turns.map((t) => ({
                    index: t.index,
                    speaker: t.speaker,
                    text: t.text,
                    startMs: t.startMs,
                    endMs: t.endMs,
                    interrupted: t.interrupted,
                  }))}
                />
              </CardBody>
            </Card>
          )}
        </div>
      ) : (
        <>
          {/* --- Scores --------------------------------------------------- */}
          <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
            <Card>
              <CardBody className="flex flex-col items-center py-8">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Overall
                </p>
                <p className={`mt-1 text-5xl font-bold tabular-nums ${scoreTone(report.overallScore)}`}>
                  {formatScore(report.overallScore)}
                </p>
                <p className="text-sm text-slate-400">out of 10</p>
                <div className="mt-4">
                  <RecommendationBadge recommendation={report.recommendation} />
                </div>
                {report.modelConfidence !== null && report.modelConfidence < 0.6 && (
                  <p className="mt-4 max-w-[15rem] text-center text-xs text-amber-600 dark:text-amber-400">
                    Low confidence ({Math.round(report.modelConfidence * 100)}%) — short or partial
                    transcript. Treat as directional.
                  </p>
                )}
              </CardBody>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Competency profile</CardTitle>
              </CardHeader>
              <CardBody className="h-72">
                <CompetencyRadar rawCompetencies={report.competencyScores} />
              </CardBody>
            </Card>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <ScoreTile label="Communication" score={report.communicationScore} />
            <ScoreTile label="Technical" score={report.technicalScore} />
            <ScoreTile label="Problem solving" score={report.problemSolvingScore} />
          </div>

          {/* --- Narrative ------------------------------------------------ */}
          <Card>
            <CardHeader>
              <CardTitle>Summary</CardTitle>
            </CardHeader>
            <CardBody className="space-y-6">
              <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                {report.summary}
              </p>

              <div className="grid gap-6 md:grid-cols-2">
                <PointList title="Strengths" tone="success" items={report.strengths} />
                <PointList title="Areas for improvement" tone="warning" items={report.improvements} />
              </div>

              {report.redFlags.length > 0 && (
                <PointList title="Red flags" tone="danger" items={report.redFlags} />
              )}

              {report.suggestedFollowUps.length > 0 && (
                <PointList
                  title="Suggested follow-ups for the next round"
                  tone="info"
                  items={report.suggestedFollowUps}
                />
              )}
            </CardBody>
          </Card>

          {/* --- Recording + transcript ------------------------------------ */}
          <Card>
            <CardHeader>
              <CardTitle>Recording and transcript</CardTitle>
            </CardHeader>
            <CardBody>
              <Playback
                recordingUrl={
                  session.recordingObjectKey ? `/api/recordings/${session.id}` : null
                }
                turns={session.turns.map((t) => ({
                  index: t.index,
                  speaker: t.speaker,
                  text: t.text,
                  startMs: t.startMs,
                  endMs: t.endMs,
                  interrupted: t.interrupted,
                }))}
              />
            </CardBody>
          </Card>

          {/* --- Question by question -------------------------------------- */}
          <Card>
            <CardHeader>
              <CardTitle>Question-by-question breakdown</CardTitle>
            </CardHeader>
            <CardBody className="space-y-4">
              {report.questionEvaluations.map((qe) => (
                <details
                  key={qe.id}
                  className="group rounded-xl border border-slate-200 dark:border-slate-800"
                  open={qe.score < 6}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-4 px-4 py-3">
                    <span className="text-xs font-medium tabular-nums text-slate-400">
                      Q{qe.order}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">
                      {qe.questionText}
                    </span>
                    {!qe.answered && <Badge tone="neutral">Not answered</Badge>}
                    <span
                      className={`text-sm font-semibold tabular-nums ${scoreTone(qe.score)}`}
                    >
                      {formatScore(qe.score)}
                    </span>
                  </summary>

                  <div className="space-y-4 border-t border-slate-200 px-4 py-4 dark:border-slate-800">
                    <div className="grid gap-4 md:grid-cols-2">
                      <Panel title="Candidate response">
                        <p>{qe.candidateAnswer}</p>
                        {qe.startMs !== null && (
                          <div className="mt-2">
                            <SeekLink startMs={qe.startMs} />
                          </div>
                        )}
                      </Panel>
                      <Panel title="Expected (rubric)">
                        <p>{qe.expectedRubric || "No rubric recorded for this question."}</p>
                      </Panel>
                    </div>

                    <div>
                      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Assessment
                      </h4>
                      <p className="text-sm text-slate-700 dark:text-slate-200">{qe.rationale}</p>
                    </div>

                    {qe.evidenceQuotes.length > 0 && (
                      <div>
                        <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Evidence
                        </h4>
                        <ul className="space-y-1.5">
                          {qe.evidenceQuotes.map((quote, i) => (
                            <li
                              key={i}
                              className="border-l-2 border-slate-300 pl-3 text-sm italic text-slate-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              &ldquo;{quote}&rdquo;
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </details>
              ))}
            </CardBody>
          </Card>

          {/* --- Integrity + provenance ------------------------------------ */}
          {session.integrityFlags.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Session integrity signals</CardTitle>
              </CardHeader>
              <CardBody>
                <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
                  Signals only. They are not evidence of misconduct and are excluded from scoring.
                </p>
                <ul className="space-y-1.5 text-sm">
                  {session.integrityFlags.map((flag) => (
                    <li key={flag.id} className="flex items-center gap-3">
                      <span className="font-mono text-xs text-slate-400">
                        {formatDuration(flag.atMs)}
                      </span>
                      <span>{flag.kind.replaceAll("_", " ").toLowerCase()}</span>
                      {flag.detail && (
                        <span className="text-slate-500 dark:text-slate-400">{flag.detail}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          )}

          <p className="text-xs text-slate-400">
            Generated by {report.model ?? "unknown model"} ({report.promptVersion}) in{" "}
            {report.latencyMs ? `${(report.latencyMs / 1000).toFixed(1)}s` : "—"}. AI evaluation is a
            decision aid, not a decision.
          </p>
        </>
      )}
    </div>
  );
}

function ScoreTile({ label, score }: { label: string; score: number | null }) {
  return (
    <Card>
      <CardBody className="py-4">
        <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
        <p className={`mt-1 text-xl font-semibold tabular-nums ${scoreTone(score)}`}>
          {formatScore(score)}
        </p>
      </CardBody>
    </Card>
  );
}

function PointList({
  title,
  items,
  tone,
}: {
  title: string;
  items: string[];
  tone: "success" | "warning" | "danger" | "info";
}) {
  if (items.length === 0) return null;

  const dot = {
    success: "bg-emerald-500",
    warning: "bg-amber-500",
    danger: "bg-rose-500",
    info: "bg-sky-500",
  }[tone];

  return (
    <div>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
      <ul className="space-y-2">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2.5 text-sm text-slate-700 dark:text-slate-200">
            <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/50">
      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
      </h4>
      <div className="text-sm text-slate-700 dark:text-slate-200">{children}</div>
    </div>
  );
}
