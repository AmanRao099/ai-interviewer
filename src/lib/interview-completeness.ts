export const COMPLETENESS_DEFAULTS = {
  minWords: 50,
  minAnswerWords: 10,
  minSubstantiveAnswers: 2,
  minAskedCoverage: 0.6,
  minRequiredCoverage: 0.6,
};

/** Aggregates all fragments/follow-ups by question; reconnects do not reset coverage. */
export function interviewCompleteness(
  questions: Array<{ id: string; required: boolean; kind: string }>,
  turns: Array<{ speaker: string; text: string; questionSpecId: string | null }>,
  questionsAsked: number,
  policy = COMPLETENESS_DEFAULTS,
) {
  const substantive = questions.filter((q) => q.kind !== "CLOSING");
  const counts = new Map<string, number>();
  let words = 0;
  for (const turn of turns) {
    if (turn.speaker !== "CANDIDATE") continue;
    const count = turn.text.trim().split(/\s+/u).filter(Boolean).length;
    words += count;
    if (turn.questionSpecId) counts.set(turn.questionSpecId, (counts.get(turn.questionSpecId) ?? 0) + count);
  }
  const answered = substantive.filter((q) => (counts.get(q.id) ?? 0) >= policy.minAnswerWords);
  const required = substantive.filter((q) => q.required);
  const requiredAnswered = answered.filter((q) => q.required).length;
  const complete = substantive.length > 0 && words >= policy.minWords
    && answered.length >= Math.min(policy.minSubstantiveAnswers, substantive.length)
    && questionsAsked / Math.max(1, questions.length) >= policy.minAskedCoverage
    && (required.length === 0 || requiredAnswered / required.length >= policy.minRequiredCoverage);
  return { complete, words, substantiveAnswers: answered.length, requiredAnswered, required: required.length };
}
