"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { InterviewStatus } from "@prisma/client";
import { resendInvite, revokeInvite } from "@/server/actions/session";

/** Row actions on the candidate board. Copy is the common case, so it leads. */
export function InviteActions({
  sessionId,
  token,
  status,
}: {
  sessionId: string;
  token: string;
  status: InterviewStatus;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const canResend = status === "PENDING" || status === "EXPIRED";
  const canRevoke = status === "PENDING" || status === "IN_PROGRESS";

  const copy = async () => {
    const url = `${window.location.origin}/interview/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Invite link copied");
    } catch {
      // Clipboard is blocked in some embedded contexts; show the link instead.
      toast.message("Copy this link", { description: url, duration: 20_000 });
    }
  };

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) => {
    startTransition(async () => {
      const result = await fn();
      if (!result.ok) {
        toast.error(result.error ?? "Something went wrong");
        return;
      }
      toast.success(success);
      router.refresh();
    });
  };

  return (
    <div className="flex items-center justify-end gap-3 text-xs">
      {canRevoke && (
        <button onClick={copy} className="text-slate-500 hover:underline dark:text-slate-400">
          Copy link
        </button>
      )}
      {canResend && (
        <button
          disabled={pending}
          onClick={() => run(() => resendInvite(sessionId), "Invite re-sent")}
          className="text-slate-500 hover:underline disabled:opacity-50 dark:text-slate-400"
        >
          Resend
        </button>
      )}
      {canRevoke && (
        <button
          disabled={pending}
          onClick={() => run(() => revokeInvite(sessionId), "Invite revoked")}
          className="text-rose-600 hover:underline disabled:opacity-50"
        >
          Revoke
        </button>
      )}
    </div>
  );
}
