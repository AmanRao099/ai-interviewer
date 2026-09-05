"use client";

import { useCallback, useRef, useState } from "react";
import { LiveKitRoom } from "@livekit/components-react";
import "@livekit/components-styles";
import { Button, Card, CardBody } from "@/components/ui";
import type { CandidateView } from "@/server/interview-access";
import { DeviceCheck, type DeviceCheckResult } from "./device-check";
import { InterviewRoom } from "./interview-room";

type Phase = "brief" | "check" | "connecting" | "live" | "done" | "error";

interface JoinResponse {
  ok: boolean;
  token?: string;
  serverUrl?: string;
  maxDurationSeconds?: number;
  error?: string;
  body?: string;
  title?: string;
}

/**
 * Phase machine for the candidate journey:
 *   brief -> check -> connecting -> live -> done
 *
 * Connection credentials are fetched only after the device check passes, so a
 * LiveKit room is never spun up for a candidate who cannot actually take part.
 */
export function InterviewClient({
  token,
  session,
}: {
  token: string;
  session: CandidateView;
}) {
  const [phase, setPhase] = useState<Phase>("brief");
  const [error, setError] = useState<string | null>(null);
  const [connection, setConnection] = useState<{
    token: string;
    serverUrl: string;
    maxDurationSeconds: number;
  } | null>(null);
  const intentionalEnd = useRef(false);

  const brand = session.organization.brandColor;

  const finishSuccessfully = useCallback(() => {
    intentionalEnd.current = true;
    setPhase("done");
  }, []);

  const handleDisconnected = useCallback(async () => {
    if (intentionalEnd.current) return;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const response = await fetch(`/api/interview/${token}`, { cache: "no-store" });
        const data = (await response.json()) as { ok?: boolean; reason?: string };
        if (data.reason === "already_completed") {
          finishSuccessfully();
          return;
        }
      } catch {
        // Retry briefly while the room-finished webhook commits finalization.
      }
    }
    setError("The connection ended before completion was confirmed. Recheck your network and rejoin; your saved responses will be preserved.");
    setPhase("error");
  }, [finishSuccessfully, token]);

  const join = useCallback(
    async (check: DeviceCheckResult) => {
      setPhase("connecting");
      setError(null);

      try {
        const res = await fetch(`/api/interview/${token}/join`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            consent: true,
            deviceCheck: {
              camera: check.camera,
              microphone: check.microphone,
              speakerTested: check.speakerTested,
            },
          }),
        });

        const data = (await res.json()) as JoinResponse;

        if (!res.ok || !data.ok || !data.token || !data.serverUrl) {
          setError(data.error ?? data.body ?? "Could not start the interview.");
          setPhase("error");
          return;
        }

        setConnection({
          token: data.token,
          serverUrl: data.serverUrl,
          maxDurationSeconds: data.maxDurationSeconds ?? session.interview.maxDurationMinutes * 60,
        });
        setPhase("live");
      } catch {
        setError("Network problem. Check your connection and try again.");
        setPhase("error");
      }
    },
    [token, session.interview.maxDurationMinutes],
  );

  if (phase === "live" && connection) {
    return (
      <LiveKitRoom
        token={connection.token}
        serverUrl={connection.serverUrl}
        connect
          audio={{ echoCancellation: true, noiseSuppression: true, autoGainControl: true }}
        video
        onDisconnected={() => void handleDisconnected()}
        onError={(e) => {
          setError(e.message);
          setPhase("error");
        }}
      >
        <InterviewRoom
          token={token}
          session={session}
          maxDurationSeconds={connection.maxDurationSeconds}
        />
      </LiveKitRoom>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
      {phase === "brief" && (
        <Card className="w-full max-w-lg">
          <CardBody className="space-y-6">
            <div className="flex items-center gap-3">
              <span
                className="flex size-10 items-center justify-center rounded-xl text-base font-bold text-white"
                style={{ backgroundColor: brand }}
              >
                {session.organization.name.charAt(0).toUpperCase()}
              </span>
              <div>
                <p className="text-sm font-medium">{session.organization.name}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {session.interview.roleTitle}
                </p>
              </div>
            </div>

            <div>
              <h1 className="text-xl font-semibold">Hi {session.candidateName.split(" ")[0]},</h1>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                You&apos;re about to take a {session.interview.durationMinutes}-minute interview with
                an AI interviewer. It will ask about {session.interview.questionCount} questions and
                you can answer out loud, exactly like a normal conversation.
              </p>
            </div>

            <ul className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
              <Bullet>Find a quiet room with a stable internet connection.</Bullet>
              <Bullet>Speak naturally — you can interrupt the interviewer at any point.</Bullet>
              <Bullet>The interview ends automatically. There&apos;s nothing to submit.</Bullet>
              {session.interview.recordVideo && (
                <Bullet>
                  Your audio and video are recorded and shared with the hiring team at{" "}
                  {session.organization.name}.
                </Bullet>
              )}
            </ul>

            <div className="rounded-lg bg-slate-100 px-4 py-3 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              By continuing you consent to this interview being recorded, transcribed, and reviewed
              by {session.organization.name} for the purpose of this application.
            </div>

            <Button
              size="lg"
              className="w-full"
              style={{ backgroundColor: brand }}
              onClick={() => setPhase("check")}
            >
              I agree — check my devices
            </Button>
          </CardBody>
        </Card>
      )}

      {phase === "check" && <DeviceCheck brandColor={brand} onReady={join} />}

      {phase === "connecting" && (
        <Card className="w-full max-w-sm">
          <CardBody className="flex flex-col items-center gap-4 py-12 text-center">
            <div
              className="size-10 animate-spin rounded-full border-4 border-slate-200 dark:border-slate-700"
              style={{ borderTopColor: brand }}
            />
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Setting up your interview room…
            </p>
          </CardBody>
        </Card>
      )}

      {phase === "done" && (
        <Card className="w-full max-w-md">
          <CardBody className="space-y-4 py-12 text-center">
            <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-emerald-100 text-xl text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
              ✓
            </div>
            <h1 className="text-xl font-semibold">Interview complete</h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Thanks, {session.candidateName.split(" ")[0]}. Your responses have been submitted to{" "}
              {session.organization.name}. You can close this tab.
            </p>
            {session.organization.supportEmail && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Questions? Contact{" "}
                <a
                  href={`mailto:${session.organization.supportEmail}`}
                  className="underline"
                >
                  {session.organization.supportEmail}
                </a>
              </p>
            )}
          </CardBody>
        </Card>
      )}

      {phase === "error" && (
        <Card className="w-full max-w-md">
          <CardBody className="space-y-4 py-10 text-center">
            <h1 className="text-lg font-semibold">Something went wrong</h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">{error}</p>
            <Button variant="outline" onClick={() => setPhase("check")}>
              Try again
            </Button>
          </CardBody>
        </Card>
      )}
    </main>
  );
}

function Bullet({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-slate-400" aria-hidden />
      <span>{children}</span>
    </li>
  );
}
