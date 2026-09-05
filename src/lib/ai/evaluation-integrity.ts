export type IntegrityCompetencyScore = {
  key: string;
  label: string;
  score: number;
  weight: number;
  rationale: string;
};

type RawCompetency = { key?: unknown; label?: unknown; weight?: unknown };
type QuestionResult = { order: number; answered: boolean; evidenceQuotes: string[] };
type TranscriptTurn = { speaker: string; text: string; questionSpecId?: string | null };

/** Replace every model-controlled identity/weight field with the immutable rubric. */
export function normalizeCompetencyScores(
  suppliedScores: IntegrityCompetencyScore[],
  rawCompetencies: unknown,
): IntegrityCompetencyScore[] {
  if (!Array.isArray(rawCompetencies)) throw new Error("Session competency model is invalid");
  const expected = rawCompetencies.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid competency definition");
    const value = item as RawCompetency;
    if (typeof value.key !== "string" || !value.key || typeof value.label !== "string" || !value.label) throw new Error("Invalid competency identity");
    const weight = typeof value.weight === "number" ? value.weight : 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error("Competency weights must be positive");
    return [{ key: value.key, label: value.label, weight }];
  });
  if (new Set(expected.map((item) => item.key)).size !== expected.length) throw new Error("Duplicate competency definitions");
  if (expected.length === 0) throw new Error("Session has no valid competencies");

  const supplied = new Map(suppliedScores.map((score) => [score.key, score]));
  if (supplied.size !== suppliedScores.length) throw new Error("Model returned duplicate competency keys");
  if (supplied.size !== expected.length) throw new Error("Model returned an incomplete competency set");
  return expected.map((definition) => {
    const score = supplied.get(definition.key);
    if (!score) throw new Error(`Model omitted competency ${definition.key}`);
    if (!Number.isFinite(score.score) || score.score < 1 || score.score > 10) throw new Error("Invalid competency score");
    return { ...score, label: definition.label, weight: definition.weight };
  });
}

export function weightedOverall(scores: IntegrityCompetencyScore[]): number {
  const totalWeight = scores.reduce((sum, score) => sum + score.weight, 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new Error("Competency weights must be positive");
  }
  const weighted = scores.reduce((sum, score) => sum + score.score * score.weight, 0);
  return Math.round(Math.min(10, Math.max(1, weighted / totalWeight)) * 10) / 10;
}

export function isCandidateQuote(quote: string, candidateTurns: string[]): boolean {
  return quote.trim().length > 0 && candidateTurns.some((text) => text.includes(quote));
}

/** Require a complete question set and quotes copied from candidate turns only. */
export function validateQuestionEvidence(
  results: QuestionResult[],
  questions: Array<{ order: number; id?: string }>,
  turns: TranscriptTurn[],
): void {
  const expectedOrders = new Set(questions.map((question) => question.order));
  const returnedOrders = new Set(results.map((question) => question.order));
  if (
    returnedOrders.size !== results.length ||
    returnedOrders.size !== expectedOrders.size ||
    [...expectedOrders].some((order) => !returnedOrders.has(order))
  ) {
    throw new Error("Model returned an incomplete or duplicate question set");
  }

  const candidates = turns.filter((turn) => turn.speaker === "CANDIDATE");
  for (const question of results) {
    const spec = questions.find((q) => q.order === question.order);
    // Once any attribution exists, unassigned/wrong-question speech cannot justify this question.
    const attributed = candidates.some((t) => t.questionSpecId);
    const candidateTurns = candidates.filter((t) => !attributed || (spec?.id && t.questionSpecId === spec.id)).map((t) => t.text);
    if (!question.answered && question.evidenceQuotes.length) throw new Error("Unanswered question contains evidence");
    if (question.answered && question.evidenceQuotes.length === 0) {
      throw new Error(`Question ${question.order} has no candidate evidence quote`);
    }
    for (const quote of question.evidenceQuotes) {
      if (!isCandidateQuote(quote, candidateTurns)) {
        throw new Error(`Question ${question.order} contains a non-verbatim evidence quote`);
      }
    }
  }
}
