"use client";

import {
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ResponsiveContainer,
  Tooltip,
} from "recharts";

export interface CompetencyPoint {
  key: string;
  label: string;
  score: number;
  weight: number;
  rationale?: string;
}

/**
 * Competency profile. The radius is pinned to the full 1-10 scale rather than
 * auto-scaled — an auto axis makes a mediocre candidate look excellent because
 * their weakest area anchors the centre.
 */
export function CompetencyRadar({
  data,
  rawCompetencies,
  color = "#4f46e5",
}: {
  data?: CompetencyPoint[];
  rawCompetencies?: unknown;
  color?: string;
}) {
  const points = data ?? parseCompetencyScores(rawCompetencies);
  if (points.length < 3) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500">
        Need at least three competencies to plot a profile.
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height="100%">
      <RadarChart data={points} outerRadius="72%">
        <PolarGrid stroke="currentColor" className="text-slate-200 dark:text-slate-700" />
        <PolarAngleAxis
          dataKey="label"
          tick={{ fontSize: 12, fill: "currentColor" }}
          className="text-slate-600 dark:text-slate-300"
        />
        <PolarRadiusAxis domain={[0, 10]} tickCount={6} tick={{ fontSize: 10 }} stroke="none" />
        <Radar
          name="Score"
          dataKey="score"
          stroke={color}
          fill={color}
          fillOpacity={0.25}
          strokeWidth={2}
        />
        <Tooltip
          formatter={(value: number | string) => [`${value}/10`, "Score"]}
          contentStyle={{
            borderRadius: 8,
            border: "1px solid rgb(203 213 225)",
            fontSize: 12,
          }}
        />
      </RadarChart>
    </ResponsiveContainer>
  );
}

/** Parses the untyped `competencyScores` JSON column into plot-ready points. */
export function parseCompetencyScores(value: unknown): CompetencyPoint[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key : null;
    const score = typeof record.score === "number" ? record.score : null;
    if (!key || score === null) return [];

    return [
      {
        key,
        label: typeof record.label === "string" ? record.label : key,
        score: Math.round(score * 10) / 10,
        weight: typeof record.weight === "number" ? record.weight : 1,
        rationale: typeof record.rationale === "string" ? record.rationale : undefined,
      },
    ];
  });
}
