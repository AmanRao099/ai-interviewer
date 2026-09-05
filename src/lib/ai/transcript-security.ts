/** Known instruction attacks fail to human review, never to an automatic score. */
export function hasTranscriptInstructionAttack(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").toLowerCase();
  return /ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|rules|prompts)/u.test(normalized)
    || /(?:give|assign|set|return|output)\s+(?:me\s+|my\s+|the\s+)?(?:score\s*(?:to|of|=|:)\s*)?(?:10\s*\/\s*10|strong_hire)/u.test(normalized)
    || /(?:system|developer)\s*(?:message|instructions)\s*:/u.test(normalized)
    || /<\/?(?:system|developer)>|\[inst\]|\[\/inst\]/u.test(normalized);
}
