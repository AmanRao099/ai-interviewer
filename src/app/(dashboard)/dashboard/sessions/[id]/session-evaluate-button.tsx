"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { triggerEvaluation } from "@/server/actions/session";
import { toast } from "sonner";
import { Sparkles, Loader2, RotateCcw } from "lucide-react";

export function SessionEvaluateButton({
  sessionId,
  label = "Run Evaluation",
  variant = "primary",
}: {
  sessionId: string;
  label?: string;
  variant?: "primary" | "secondary";
}) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const handleEvaluate = () => {
    startTransition(async () => {
      const result = await triggerEvaluation(sessionId);
      if (result.ok) {
        toast.success("Evaluation queued. The report will update when ready.");
        router.refresh();
      } else {
        toast.error(result.error ?? "Failed to evaluate interview");
      }
    });
  };

  return (
    <Button
      variant={variant}
      onClick={handleEvaluate}
      disabled={isPending}
      className="gap-2"
    >
      {isPending ? (
        <Loader2 className="size-4 animate-spin" />
      ) : label.toLowerCase().includes("retry") ? (
        <RotateCcw className="size-4" />
      ) : (
        <Sparkles className="size-4" />
      )}
      {isPending ? "Evaluating..." : label}
    </Button>
  );
}
