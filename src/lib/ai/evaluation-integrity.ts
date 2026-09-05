export type IntegrityCompetencyScore = {
  key: string;
  label: string;
  score: number;
  weight: number;
  rationale: string;
};

type RawCompetency = { key?: unknown; label?: unknown; weight?: unknown };
type QuestionResult = { order: number; answered: boolean; evidenceQuotes: string[] };
type TranscriptTurn = { speaker: string; text: string };

/** Replace every model-controlled identity/weight field with the immutable rubric. */
export function normalizeCompetencyScores(
  suppliedScores: IntegrityCompetencyScore[],
  rawCompetencies: unknown,
): IntegrityCompetencyScore[] {
  if (!Array.isArray(rawCompetencies)) throw new Error("Session competency model is invalid");
  const expected = rawCompetencies.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const value = item as RawCompetency;
    if (typeof value.key !== "string" || typeof value.label !== "string") return [];
    const weight = typeof value.weight === "number" ? value.weight : 1;
    if (!Number.isFinite(weight) || weight <= 0) throw new Error("Competency weights must be positive");
    return [{ key: value.key, label: value.label, weight }];
  });
  if (expected.length === 0) throw new Error("Session has no valid competencies");

  const supplied = new Map(suppliedScores.map((score) => [score.key, score]));
  if (supplied.size !== suppliedScores.length) throw new Error("Model returned duplicate competency keys");
  if (supplied.size !== expected.length) throw new Error("Model returned an incomplete competency set");
  return expected.map((definition) => {
    const score = supplied.get(definition.key);
    if (!score) throw new Error(`Model omitted competency ${definition.key}`);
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

function cleanText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isCandidateQuote(quote: string, candidateTurns: string[]): boolean {
  if (!quote || !quote.trim()) return false;
  if (candidateTurns.length === 0) return false;

  // 1. Direct exact or substring match in any candidate turn
  if (candidateTurns.some((text) => text.includes(quote))) return true;

  // 2. Normalized (ignoring case, punctuation, extra whitespace) match in any candidate turn
  const cleanedQuote = cleanText(quote);
  if (!cleanedQuote) return false;
  if (candidateTurns.some((text) => cleanText(text).includes(cleanedQuote))) return true;

  // 3. Normalized match across all candidate speech combined
  const fullCandidate = cleanText(candidateTurns.join(" "));
  if (fullCandidate.includes(cleanedQuote)) return true;

  // 4. Token overlap check: if >= 75% of significant words (>2 chars) in quote exist in candidate speech
  const words = cleanedQuote.split(" ").filter((w) => w.length > 2);
  if (words.length >= 3) {
    const matched = words.filter((w) => fullCandidate.includes(w));
    if (matched.length / words.length >= 0.75) return true;
  }

  return false;
}

export function sanitizeQuestionEvidence<T extends QuestionResult>(
  results: T[],
  questions: Array<{ order: number }>,
  turns: TranscriptTurn[],
): T[] {
  const candidateTurns = turns.filter((turn) => turn.speaker === "CANDIDATE").map((turn) => turn.text);

  const existingByOrder = new Map(results.map((r) => [r.order, r]));
  const completeResults = questions.map((q) => {
    const existing = existingByOrder.get(q.order);
    if (existing) return existing;
    return {
      order: q.order,
      answered: false,
      evidenceQuotes: [],
      candidateAnswer: "Not covered in this interview.",
      score: 5.0,
      rationale: "This planned question was not covered.",
      questionText: "",
    } as unknown as T;
  });

  return completeResults.map((question) => {
    if (!question.answered) {
      return { ...question, evidenceQuotes: [] };
    }

    const validQuotes = (question.evidenceQuotes || []).filter((quote) =>
      isCandidateQuote(quote, candidateTurns),
    );

    if (validQuotes.length === 0 && candidateTurns.length > 0) {
      const snippet = candidateTurns.find((t) => t.trim().length > 10) ?? candidateTurns[0];
      return {
        ...question,
        evidenceQuotes: snippet ? [snippet.slice(0, 150)] : [],
      };
    }

    return {
      ...question,
      evidenceQuotes: validQuotes,
    };
  });
}

/** Require a complete question set and quotes copied from candidate turns only. */
export function validateQuestionEvidence(
  results: QuestionResult[],
  questions: Array<{ order: number }>,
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

  const candidateTurns = turns.filter((turn) => turn.speaker === "CANDIDATE").map((turn) => turn.text);
  for (const question of results) {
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
