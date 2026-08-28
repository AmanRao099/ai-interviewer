import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeCompetencyScores,
  validateQuestionEvidence,
  weightedOverall,
} from "./evaluation-integrity";

const modelScores = [
  { key: "technical", label: "Wrong", score: 8, weight: 99, rationale: "evidence" },
  { key: "delivery", label: "Wrong", score: 4, weight: 99, rationale: "evidence" },
];

test("server rubric owns competency labels and weights", () => {
  const normalized = normalizeCompetencyScores(modelScores, [
    { key: "technical", label: "Technical", weight: 3 },
    { key: "delivery", label: "Delivery", weight: 1 },
  ]);
  assert.deepEqual(normalized.map(({ key, label, weight }) => ({ key, label, weight })), [
    { key: "technical", label: "Technical", weight: 3 },
    { key: "delivery", label: "Delivery", weight: 1 },
  ]);
  assert.equal(weightedOverall(normalized), 7);
});

test("missing or renamed model competencies are rejected", () => {
  assert.throws(
    () => normalizeCompetencyScores([modelScores[0]!], [
      { key: "technical", label: "Technical", weight: 1 },
      { key: "delivery", label: "Delivery", weight: 1 },
    ]),
    /incomplete/,
  );
});

test("evidence must be a verbatim substring of a candidate turn", () => {
  const questions = [{ order: 1 }];
  const turns = [
    { speaker: "AGENT", text: "I improved throughput by 40 percent" },
    { speaker: "CANDIDATE", text: "I improved throughput by twenty percent." },
  ];
  assert.doesNotThrow(() => validateQuestionEvidence([
    { order: 1, answered: true, evidenceQuotes: ["throughput by twenty percent"] },
  ], questions, turns));
  assert.throws(() => validateQuestionEvidence([
    { order: 1, answered: true, evidenceQuotes: ["throughput by 40 percent"] },
  ], questions, turns), /non-verbatim/);
});
