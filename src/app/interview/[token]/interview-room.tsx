"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BarVisualizer,
  isTrackReference,
  RoomAudioRenderer,
  useLocalParticipant,
  useRoomContext,
  useTranscriptions,
  useVoiceAssistant,
  VideoTrack,
  useTracks,
  type TrackReference,
} from "@livekit/components-react";
import { RoomEvent, Track } from "livekit-client";
import { Button } from "@/components/ui";
import { cn, formatDuration } from "@/lib/utils";
import type { CandidateView } from "@/server/interview-access";

type Turn = {
  speaker: "AGENT" | "CANDIDATE" | "SYSTEM";
  text: string;
  startMs: number;
};

/**
 * The live interview surface. Rendered inside `<LiveKitRoom>`, so every hook
 * here has room context.
 *
 * Two independent transcript paths run at once:
 *   1. The agent worker writes authoritative turns server-side.
 *   2. This component mirrors what it hears into a local buffer and flushes it
 *      to /buffer on a heartbeat and on unload.
 * Path 2 exists solely so a dead agent process cannot erase the interview.
 */
export function InterviewRoom({
  token,
  session,
  maxDurationSeconds,
  onEnded,
}: {
  token: string;
  session: CandidateView;
  maxDurationSeconds: number;
  onEnded: () => void;
}) {
  const room = useRoomContext();
  const { state: agentState, audioTrack } = useVoiceAssistant();
  const { localParticipant } = useLocalParticipant();
  const transcriptions = useTranscriptions();

  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [ending, setEnding] = useState(false);
  const [showTranscript, setShowTranscript] = useState(true);

  const brand = session.organization.brandColor;

  const cameraTracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: false }]);
  // `withPlaceholder: false` still widens to the placeholder union — narrow it
  // so `VideoTrack` gets a reference that definitely has a publication.
  const localVideo = cameraTracks.find(
    (t) => t.participant.isLocal && isTrackReference(t),
  ) as TrackReference | undefined;

  // --- Elapsed timer -------------------------------------------------------
  useEffect(() => {
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  // --- Turns derived from LiveKit text streams -----------------------------
  const turns: Turn[] = useMemo(
    () =>
      transcriptions.map((t) => ({
        speaker:
          t.participantInfo.identity === localParticipant?.identity
            ? ("CANDIDATE" as const)
            : ("AGENT" as const),
        text: t.text,
        startMs: Math.max(0, t.streamInfo.timestamp - startedAt),
      })),
    [transcriptions, localParticipant?.identity, startedAt],
  );

  const turnsRef = useRef<Turn[]>([]);
  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  // --- Fallback buffer flush ----------------------------------------------
  useEffect(() => {
    const flush = (reason: "heartbeat" | "disconnect" | "complete") => {
      const payload = JSON.stringify({
        buffer: { turns: turnsRef.current, reason },
        flags: [],
      });

      if (reason === "heartbeat") {
        void fetch(`/api/interview/${token}/buffer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
        return;
      }

      // sendBeacon survives page teardown; fetch does not reliably.
      navigator.sendBeacon?.(
        `/api/interview/${token}/buffer`,
        new Blob([payload], { type: "application/json" }),
      );
    };

    const heartbeat = setInterval(() => flush("heartbeat"), 30_000);
    const onUnload = () => flush("disconnect");
    window.addEventListener("pagehide", onUnload);

    return () => {
      clearInterval(heartbeat);
      window.removeEventListener("pagehide", onUnload);
      flush("disconnect");
    };
  }, [token]);

  // --- Room lifecycle ------------------------------------------------------
  useEffect(() => {
    const handleDisconnect = () => onEnded();
    room.on(RoomEvent.Disconnected, handleDisconnect);
    return () => {
      room.off(RoomEvent.Disconnected, handleDisconnect);
    };
  }, [room, onEnded]);

  // --- Hard cap ------------------------------------------------------------
  useEffect(() => {
    if (elapsed < maxDurationSeconds) return;
    void room.disconnect();
  }, [elapsed, maxDurationSeconds, room]);

  const remaining = Math.max(0, maxDurationSeconds - elapsed);
  const lowTime = remaining < 120;

  return (
    <div className="interview-shell flex flex-col bg-slate-950 text-white">
      <RoomAudioRenderer />

      <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
        <div className="flex items-center gap-3">
          <span
            className="flex size-8 items-center justify-center rounded-lg text-sm font-bold"
            style={{ backgroundColor: brand }}
          >
            {session.organization.name.charAt(0).toUpperCase()}
          </span>
          <div className="leading-tight">
            <p className="text-sm font-medium">{session.interview.roleTitle}</p>
            <p className="text-xs text-white/50">{session.organization.name}</p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2 text-sm tabular-nums">
            <span className="size-2 rounded-full bg-rose-500" aria-hidden />
            <span className={cn(lowTime && "text-amber-400")}>{formatDuration(remaining * 1000)}</span>
            <span className="text-white/40">left</span>
          </div>
          <Button
            variant="danger"
            size="sm"
            loading={ending}
            onClick={() => {
              setEnding(true);
              void room.disconnect();
            }}
          >
            End interview
          </Button>
        </div>
      </header>

      <main className="grid flex-1 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-[1fr_360px]">
        <div className="grid min-h-0 grid-rows-[1fr_auto] gap-4">
          {/* AI interviewer presence */}
          <div className="relative flex min-h-0 items-center justify-center rounded-2xl bg-slate-900">
            <div className="flex flex-col items-center gap-6">
              <div
                className={cn(
                  "relative flex size-32 items-center justify-center rounded-full text-3xl font-semibold",
                  agentState === "speaking" && "speaking-ring",
                )}
                style={{ backgroundColor: brand, color: "white" }}
              >
                AI
              </div>

              <div className="h-16 w-64">
                <BarVisualizer
                  state={agentState}
                  trackRef={audioTrack}
                  barCount={7}
                  options={{ minHeight: 8 }}
                />
              </div>

              <p className="text-sm text-white/60">{describeAgentState(agentState)}</p>
            </div>
          </div>

          {/* Candidate self-view */}
          <div className="relative aspect-video w-56 overflow-hidden rounded-xl bg-slate-900 ring-1 ring-white/10">
            {localVideo ? (
              <VideoTrack trackRef={localVideo} className="size-full scale-x-[-1] object-cover" />
            ) : (
              <div className="flex size-full items-center justify-center text-xs text-white/40">
                Camera off
              </div>
            )}
            <span className="absolute bottom-2 left-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px]">
              {session.candidateName}
            </span>
          </div>
        </div>

        {/* Live transcript — the fallback surface candidates can read if audio fails */}
        <aside
          className={cn(
            "flex min-h-0 flex-col rounded-2xl bg-slate-900",
            !showTranscript && "hidden lg:flex",
          )}
        >
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
            <h2 className="text-sm font-medium">Live transcript</h2>
            <button
              onClick={() => setShowTranscript((v) => !v)}
              className="text-xs text-white/50 hover:text-white lg:hidden"
            >
              Hide
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {turns.length === 0 ? (
              <p className="text-sm text-white/40">
                The interviewer will begin shortly. Your words appear here as you speak.
              </p>
            ) : (
              turns.map((turn, i) => (
                <div key={i} className="text-sm">
                  <span
                    className={cn(
                      "mb-0.5 block text-xs font-medium",
                      turn.speaker === "AGENT" ? "text-white/50" : "text-brand-300",
                    )}
                  >
                    {turn.speaker === "AGENT" ? "Interviewer" : "You"}
                  </span>
                  <p className="text-white/85">{turn.text}</p>
                </div>
              ))
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}

function describeAgentState(state: string): string {
  switch (state) {
    case "connecting":
    case "initializing":
      return "Connecting your interviewer…";
    case "listening":
      return "Listening — go ahead";
    case "thinking":
      return "Thinking…";
    case "speaking":
      return "Speaking";
    case "failed":
      return "The interviewer had a problem. Your answers so far are saved.";
    case "disconnected":
      return "Interviewer disconnected";
    default:
      return "Ready";
  }
}
