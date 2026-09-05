import "server-only";
import { generateObject } from "ai";
import {
  EvaluationStatus,
  InterviewStatus,
  Prisma,
  Speaker,
  type EvaluationReport,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { evaluationSchema, type Evaluation } from "@/lib/ai/schemas";
import { fallbackModel, primaryModel, primaryModelId } from "@/lib/ai/provider";
import { formatDuration } from "@/lib/utils";
import { readTemplateSnapshot, snapshotTemplate } from "@/server/template-snapshot";
import {
  normalizeCompetencyScores,
  sanitizeQuestionEvidence,
  validateQuestionEvidence,
  weightedOverall,
} from "@/lib/ai/evaluation-integrity";

export const EVAL_PROMPT_VERSION = "eval-2026-08-27";

const SYSTEM = `You are an impartial senior hiring panelist producing a structured assessment from an interview transcript.

Evidence rules — these override everything else:
- Score ONLY what the candidate actually said. Never infer skill from confidence, accent, fluency, vocabulary size, or speaking speed.
- If a question was never asked, or the candidate never answered it, set answered=false and score it 5.0 with a rationale stating it was not covered. Do not penalise the candidate for the interviewer's omission.
- Every score must be traceable to the transcript. evidenceQuotes must be verbatim substrings of what the candidate said.
- A short but correct and complete answer outranks a long vague one.
- Transcripts come from automatic speech recognition. Treat garbled words, homophones, and missing punctuation as transcription noise, not as candidate error.

Fairness rules:
- Ignore all protected characteristics and any proxy for them: name, accent, gender, age, nationality, school prestige, employment gaps, disability, parental status.
- redFlags is for substantive, evidenced concerns only — a contradiction, a fabricated claim, a stated refusal to do core job duties. Never for personality, nerves, or communication style.

Calibration for the 1-10 scale, applied per competency:
  9-10 exceptional, would raise the bar for the team
  7-8  clearly meets the bar for this seniority
  5-6  partial evidence, mixed or shallow
  3-4  significant gaps against the rubric
  1-2  no relevant evidence or fundamentally incorrect

Map recommendation from the weighted overall: >=8.5 STRONG_HIRE, >=7 HIRE, >=5.5 HOLD, >=4 PASS, else STRONG_PASS. Set modelConfidence low when the transcript is short, heavily garbled, or covers fewer than half the planned questions.`;

interface EvaluationInput {
  sessionId: string;
}

export interface EvaluationOutcome {
  reportId: string;
  status: EvaluationStatus;
  overallScore: number | null;
}

/**
 * Post-interview pipeline entrypoint. Idempotent: a second call for a session
 * that already has a READY report is a no-op, which matters because LiveKit
 * retries `room_finished` webhooks.
 */
export async function evaluateSession({
  sessionId,
}: EvaluationInput): Promise<EvaluationOutcome> {
  const session = await prisma.interviewSession.findUnique({
    where: { id: sessionId },
    include: {
      template: { include: { questions: { orderBy: { order: "asc" } } } },
      turns: { orderBy: [{ startMs: "asc" }, { index: "asc" }] },
      report: true,
    },
  });

  if (!session) throw new Error(`Session ${sessionId} not found`);
  if (
    session.status !== InterviewStatus.PROCESSING &&
    session.status !== InterviewStatus.COMPLETED &&
    session.status !== InterviewStatus.FAILED &&
    session.status !== InterviewStatus.IN_PROGRESS
  ) {
    throw new Error(`Session ${sessionId} is not finalized`);
  }
  if (session.report?.status === EvaluationStatus.READY) {
    return {
      reportId: session.report.id,
      status: EvaluationStatus.READY,
      overallScore: session.report.overallScore,
    };
  }

  // Claim the work before calling the model so the agent trigger, webhook, and
  // a manual retry cannot all spend tokens for the same report.
  const claim = await claimEvaluation(sessionId, session.report);
  if (!claim.claimed) {
    return {
      reportId: claim.report.id,
      status: claim.report.status,
      overallScore: claim.report.overallScore,
    };
  }
  const report = claim.report;

  const endedAt = session.endedAt ?? new Date();
  const durationSec = session.durationSec ?? (session.startedAt
    ? Math.max(1, Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000))
    : null);

  await prisma.interviewSession.update({
    where: { id: sessionId },
    data: {
      status: InterviewStatus.PROCESSING,
      endedAt,
      durationSec,
    },
  });

  const transcript = renderTranscript(session.turns);
  const candidateTurns = session.turns.filter((t) => t.speaker === Speaker.CANDIDATE);
  const candidateWords = candidateTurns.reduce(
    (n, t) => n + t.text.split(/\s+/).filter(Boolean).length,
    0,
  );

  // Below this there is nothing to assess; fabricating scores would be worse
  // than admitting the interview did not happen.
  if (candidateWords < 15 && candidateTurns.length < 2) {
    const failed = await prisma.evaluationReport.update({
      where: { id: report.id },
      data: {
        status: EvaluationStatus.FAILED,
        failureReason: `Insufficient candidate speech (${candidateWords} words). Interview likely abandoned.`,
      },
    });
    await prisma.interviewSession.update({
      where: { id: sessionId },
      data: { status: InterviewStatus.ABANDONED },
    });
    return { reportId: failed.id, status: EvaluationStatus.FAILED, overallScore: null };
  }

  const interview = readTemplateSnapshot(session.templateSnapshot) ?? snapshotTemplate(session.template);
  const prompt = buildEvaluationPrompt({
    roleTitle: interview.roleTitle,
    seniority: interview.seniority,
    jobDescription: interview.jobDescription,
    requiredSkills: interview.requiredSkills,
    competencies: interview.competencies as Prisma.JsonValue,
    questions: interview.questions.map((q) => ({
      order: q.order,
      prompt: q.prompt,
      expectedRubric: q.expectedRubric,
      competencyKey: q.competencyKey,
      weight: q.weight,
    })),
    durationSec: session.durationSec,
    transcript,
  });

  const startedAt = Date.now();
  let evaluation: Evaluation;
  let usedModel = primaryModelId();
  let usage: { inputTokens?: number; outputTokens?: number } = {};

  try {
    const result = await generateObject({
      model: primaryModel(),
      schema: evaluationSchema,
      system: SYSTEM,
      prompt,
      temperature: 0.2,
      maxRetries: 2,
    });
    evaluation = result.object;
    usage = result.usage ?? {};
  } catch (primaryError) {
    console.error("[evaluateSession] Primary model error:", primaryError);
    const fb = fallbackModel();
    if (!fb) {
      const failed = await prisma.evaluationReport.update({
        where: { id: report.id },
        data: {
          status: EvaluationStatus.FAILED,
          failureReason: errorMessage(primaryError),
        },
      });
      await prisma.interviewSession.update({
        where: { id: sessionId },
        data: { status: InterviewStatus.FAILED, failureReason: errorMessage(primaryError) },
      });
      return { reportId: failed.id, status: EvaluationStatus.FAILED, overallScore: null };
    }

    try {
      const result = await generateObject({
        model: fb,
        schema: evaluationSchema,
        system: SYSTEM,
        prompt,
        temperature: 0.2,
        maxRetries: 1,
      });
      evaluation = result.object;
      usage = result.usage ?? {};
      usedModel = "fallback";
    } catch (fallbackError) {
      console.error("[evaluateSession] Fallback model error:", fallbackError);
      const failed = await prisma.evaluationReport.update({
        where: { id: report.id },
        data: {
          status: EvaluationStatus.FAILED,
          failureReason: errorMessage(fallbackError),
        },
      });
      await prisma.interviewSession.update({
        where: { id: sessionId },
        data: { status: InterviewStatus.FAILED, failureReason: errorMessage(fallbackError) },
      });
      return { reportId: failed.id, status: EvaluationStatus.FAILED, overallScore: null };
    }
  }

  let competencyScores: Evaluation["competencyScores"];
  let questionEvaluations: Evaluation["questionEvaluations"];
  try {
    competencyScores = normalizeCompetencyScores(evaluation.competencyScores, interview.competencies);
    questionEvaluations = sanitizeQuestionEvidence(
      evaluation.questionEvaluations,
      interview.questions,
      session.turns,
    );
    validateQuestionEvidence(questionEvaluations, interview.questions, session.turns);
  } catch (error) {
    const reason = `Invalid evaluation evidence: ${errorMessage(error)}`;
    const failed = await prisma.evaluationReport.update({
      where: { id: report.id },
      data: { status: EvaluationStatus.FAILED, failureReason: reason },
    });
    await prisma.interviewSession.update({
      where: { id: sessionId },
      data: { status: InterviewStatus.FAILED, failureReason: reason },
    });
    return { reportId: failed.id, status: EvaluationStatus.FAILED, overallScore: null };
  }

  // Keys, labels, and weights come from the immutable session snapshot. The
  // model contributes scores and rationale only.
  const overall = weightedOverall(competencyScores);
  const recommendation = recommendationFor(overall);

  const currentQuestionIds = new Set(session.template.questions.map((question) => question.id));
  const questionSpecByOrder = new Map(interview.questions.map((q) => [q.order, q]));

  const saved = await prisma.$transaction(async (tx) => {
    await tx.questionEvaluation.deleteMany({ where: { reportId: report.id } });

    const updated = await tx.evaluationReport.update({
      where: { id: report.id },
      data: {
        status: EvaluationStatus.READY,
        overallScore: overall,
        communicationScore: evaluation.communicationScore,
        technicalScore: evaluation.technicalScore,
        problemSolvingScore: evaluation.problemSolvingScore,
        cultureFitScore: null,
        confidenceScore: null,
        recommendation,
        modelConfidence: evaluation.modelConfidence,
        summary: evaluation.summary,
        strengths: evaluation.strengths,
        improvements: evaluation.improvements,
        redFlags: evaluation.redFlags,
        suggestedFollowUps: evaluation.suggestedFollowUps,
        competencyScores: competencyScores as unknown as Prisma.InputJsonValue,
        model: usedModel,
        promptVersion: EVAL_PROMPT_VERSION,
        inputTokens: usage.inputTokens ?? null,
        outputTokens: usage.outputTokens ?? null,
        latencyMs: Date.now() - startedAt,
        rawOutput: evaluation as unknown as Prisma.InputJsonValue,
        failureReason: null,
      },
    });

    if (questionEvaluations.length > 0) {
      await tx.questionEvaluation.createMany({
        data: questionEvaluations.map((qe) => {
          const spec = questionSpecByOrder.get(qe.order);
          const span = spanForQuestion(session.turns, qe.candidateAnswer);
          return {
            reportId: report.id,
            questionSpecId: spec && currentQuestionIds.has(spec.id) ? spec.id : null,
            order: qe.order,
            questionText: spec?.prompt ?? qe.questionText,
            candidateAnswer: qe.candidateAnswer,
            expectedRubric: spec?.expectedRubric ?? "",
            score: qe.score,
            rationale: qe.rationale,
            evidenceQuotes: qe.evidenceQuotes,
            answered: qe.answered,
            startMs: span?.startMs ?? null,
            endMs: span?.endMs ?? null,
          };
        }),
      });
    }

    await tx.interviewSession.update({
      where: { id: sessionId },
      data: { status: InterviewStatus.COMPLETED, transcriptText: transcript },
    });

    return updated;
  });

  return {
    reportId: saved.id,
    status: EvaluationStatus.READY,
    overallScore: saved.overallScore,
  };
}

const EVALUATION_LEASE_MS = 10 * 60_000;

async function claimEvaluation(
  sessionId: string,
  existing: EvaluationReport | null,
): Promise<{ claimed: boolean; report: EvaluationReport }> {
  if (!existing) {
    try {
      const report = await prisma.evaluationReport.create({
        data: { sessionId, status: EvaluationStatus.RUNNING },
      });
      return { claimed: true, report };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
        throw error;
      }
      const concurrent = await prisma.evaluationReport.findUniqueOrThrow({ where: { sessionId } });
      return { claimed: false, report: concurrent };
    }
  }

  if (
    existing.status === EvaluationStatus.RUNNING &&
    Date.now() - existing.updatedAt.getTime() < EVALUATION_LEASE_MS
  ) {
    return { claimed: false, report: existing };
  }

  const claimed = await prisma.evaluationReport.updateMany({
    where: {
      id: existing.id,
      status: existing.status,
      updatedAt: existing.updatedAt,
    },
    data: { status: EvaluationStatus.RUNNING, failureReason: null },
  });

  if (claimed.count === 1) {
    const report = await prisma.evaluationReport.findUniqueOrThrow({ where: { id: existing.id } });
    return { claimed: true, report };
  }

  const concurrent = await prisma.evaluationReport.findUniqueOrThrow({ where: { id: existing.id } });
  return { claimed: false, report: concurrent };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type TurnLike = {
  speaker: Speaker;
  text: string;
  startMs: number;
  endMs: number | null;
  interrupted: boolean;
};

/** Timestamped script. The offsets let the evaluator reason about pacing. */
function renderTranscript(turns: TurnLike[]): string {
  return turns
    .map((t) => {
      const who =
        t.speaker === Speaker.AGENT
          ? "INTERVIEWER"
          : t.speaker === Speaker.CANDIDATE
            ? "CANDIDATE"
            : "SYSTEM";
      const cut = t.interrupted ? " [interrupted]" : "";
      return `[${formatDuration(t.startMs)}] ${who}${cut}: ${t.text}`;
    })
    .join("\n");
}

function buildEvaluationPrompt(input: {
  roleTitle: string;
  seniority: string;
  jobDescription: string;
  requiredSkills: string[];
  competencies: Prisma.JsonValue;
  questions: Array<{
    order: number;
    prompt: string;
    expectedRubric: string;
    competencyKey: string | null;
    weight: number;
  }>;
  durationSec: number | null;
  transcript: string;
}): string {
  const rubricBlock = input.questions
    .map(
      (q) =>
        `Q${q.order} (competency: ${q.competencyKey ?? "general"}, weight: ${q.weight})\n` +
        `  Asked: ${q.prompt}\n` +
        `  Ideal answer contains: ${q.expectedRubric}`,
    )
    .join("\n\n");

  return [
    `Role: ${input.roleTitle} (${input.seniority})`,
    input.durationSec ? `Interview length: ${formatDuration(input.durationSec * 1000)}` : "",
    `Required skills: ${input.requiredSkills.join(", ") || "not specified"}`,
    "",
    "COMPETENCY MODEL (score every one of these):",
    JSON.stringify(input.competencies),
    "",
    "JOB DESCRIPTION:",
    input.jobDescription.slice(0, 8000),
    "",
    "PLANNED QUESTIONS AND PRIVATE RUBRICS:",
    rubricBlock,
    "",
    "TRANSCRIPT:",
    input.transcript.slice(0, 120_000),
    "",
    "Produce the structured assessment. Include one questionEvaluations entry per planned question, in order, even if it was never asked.",
  ]
    .filter(Boolean)
    .join("\n");
}

function recommendationFor(overall: number) {
  if (overall >= 8.5) return "STRONG_HIRE" as const;
  if (overall >= 7) return "HIRE" as const;
  if (overall >= 5.5) return "HOLD" as const;
  if (overall >= 4) return "PASS" as const;
  return "STRONG_PASS" as const;
}

/**
 * Best-effort mapping from a summarized answer back to transcript offsets so
 * the report can deep-link the video. Matches on the longest shared token run
 * rather than exact text, since the model paraphrases.
 */
function spanForQuestion(
  turns: TurnLike[],
  candidateAnswer: string,
): { startMs: number; endMs: number } | null {
  const needle = candidateAnswer.toLowerCase().split(/\s+/).slice(0, 12).join(" ");
  if (needle.length < 10) return null;

  let best: { turn: TurnLike; overlap: number } | null = null;
  for (const turn of turns) {
    if (turn.speaker !== Speaker.CANDIDATE) continue;
    const hay = turn.text.toLowerCase();
    const overlap = needle
      .split(" ")
      .filter((w) => w.length > 3 && hay.includes(w)).length;
    if (overlap > 0 && (!best || overlap > best.overlap)) {
      best = { turn, overlap };
    }
  }

  if (!best || best.overlap < 3) return null;
  return {
    startMs: best.turn.startMs,
    endMs: best.turn.endMs ?? best.turn.startMs + 30_000,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 500);
  return String(error).slice(0, 500);
}
