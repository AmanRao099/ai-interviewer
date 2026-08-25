import { InterviewStatus, Recommendation } from "@prisma/client";
import { Badge } from "@/components/ui";

/**
 * Status vocabulary shared by every dashboard surface. Centralised so a status
 * never renders as one colour on the board and a different one in the report.
 */

const STATUS_META: Record<
  InterviewStatus,
  { label: string; tone: "neutral" | "info" | "success" | "warning" | "danger" | "brand" }
> = {
  PENDING: { label: "Invited", tone: "neutral" },
  IN_PROGRESS: { label: "In progress", tone: "info" },
  PROCESSING: { label: "Evaluating", tone: "brand" },
  COMPLETED: { label: "Completed", tone: "success" },
  EXPIRED: { label: "Expired", tone: "neutral" },
  ABANDONED: { label: "Abandoned", tone: "warning" },
  FAILED: { label: "Failed", tone: "danger" },
};

export function StatusBadge({ status }: { status: InterviewStatus }) {
  const meta = STATUS_META[status];
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

const RECOMMENDATION_META: Record<
  Recommendation,
  { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" }
> = {
  STRONG_HIRE: { label: "Strong hire", tone: "success" },
  HIRE: { label: "Hire", tone: "info" },
  HOLD: { label: "Hold", tone: "warning" },
  PASS: { label: "No hire", tone: "danger" },
  STRONG_PASS: { label: "Strong no hire", tone: "danger" },
};

export function RecommendationBadge({
  recommendation,
}: {
  recommendation: Recommendation | null;
}) {
  if (!recommendation) return <Badge tone="neutral">Not evaluated</Badge>;
  const meta = RECOMMENDATION_META[recommendation];
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

export function recommendationLabel(recommendation: Recommendation | null): string {
  return recommendation ? RECOMMENDATION_META[recommendation].label : "Not evaluated";
}
