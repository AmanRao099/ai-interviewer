"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarVisualizer,
  isTrackReference,
  RoomAudioRenderer,
  useLocalParticipant,
  useTranscriptions,
  useVoiceAssistant,
  VideoTrack,
  useTracks,
  type TrackReference,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import { Button } from "@/components/ui";
import { cn, formatDuration } from "@/lib/utils";
import type { CandidateView } from "@/server/interview-access";

type Turn = {
  speaker: "AGENT" | "CANDIDATE" | "SYSTEM";
  text: string;
  startMs: number;
};

// Cross-browser SpeechRecognition types
interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: { length: number; [index: number]: { isFinal: boolean; [index: number]: { transcript: string } } } }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

/**
 * The live interview surface. Rendered inside `<LiveKitRoom>`, so every hook
 * here has room context.
 *
 * Realtime transcription architecture:
 *   1. Client-Side Instant Speech Recognition: Web Speech API transcribes candidate
 *      speech with zero latency (~50ms) so words appear live as they are spoken.
 *   2. Server-Side LiveKit Stream: Receives interviewer voice agent transcription
 *      and acts as a seamless fallback if browser STT is unavailable.
 *   3. Authoritative Agent Turns: Agent worker writes turns to database on turn completion.
 *   4. Redundant Local Buffer: Flushed to /buffer periodically and on disconnect.
 */
export function InterviewRoom({
  token,
  session,
  maxDurationSeconds,
}: {
  token: string;
  session: CandidateView;
  maxDurationSeconds: number;
}) {
  const { state: agentState, audioTrack } = useVoiceAssistant();
  const { localParticipant } = useLocalParticipant();
  const transcriptions = useTranscriptions();

  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(true);

  // Client-side real-time STT state
  const [localCandidateTurns, setLocalCandidateTurns] = useState<Turn[]>([]);
  const [interimCandidateText, setInterimCandidateText] = useState<string>("");
  const [sttSupported, setSttSupported] = useState<boolean>(true);

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const brand = session.organization.brandColor;

  const cameraTracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: false }]);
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

  // --- Browser-side real-time live Speech Recognition ----------------------
  useEffect(() => {
    if (typeof window === "undefined") return;

    const SpeechRecognitionClass = (
      (window as unknown as { SpeechRecognition?: SpeechRecognitionConstructor }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionConstructor }).webkitSpeechRecognition
    );

    if (!SpeechRecognitionClass) {
      setSttSupported(false);
      return;
    }

    let recognition: SpeechRecognitionInstance | null = null;
    let isMounted = true;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;

    const startRecognition = () => {
      if (!isMounted || ending) return;
      try {
        recognition = new SpeechRecognitionClass();
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.lang = session.interview.language || "en-US";

        recognition.onresult = (event) => {
          if (!isMounted) return;
          let interim = "";

          for (let i = event.resultIndex; i < event.results.length; i++) {
            const item = event.results[i];
            if (!item) continue;
            const transcriptText = item[0]?.transcript?.trim() ?? "";
            if (!transcriptText) continue;

            if (item.isFinal) {
              setLocalCandidateTurns((prev) => [
                ...prev,
                {
                  speaker: "CANDIDATE",
                  text: transcriptText,
                  startMs: Math.max(0, Date.now() - startedAt),
                },
              ]);
              setInterimCandidateText("");
            } else {
              interim = interim ? `${interim} ${transcriptText}` : transcriptText;
            }
          }

          if (interim) {
            setInterimCandidateText(interim);
          }
        };

        recognition.onerror = (event) => {
          if (event.error === "not-allowed" || event.error === "service-not-allowed") {
            setSttSupported(false);
          }
        };

        recognition.onend = () => {
          if (isMounted && !ending) {
            restartTimer = setTimeout(() => {
              startRecognition();
            }, 250);
          }
        };

        recognition.start();
      } catch {
        setSttSupported(false);
      }
    };

    startRecognition();

    return () => {
      isMounted = false;
      if (restartTimer) clearTimeout(restartTimer);
      try {
        recognition?.abort();
      } catch {
        // ignore
      }
    };
  }, [session.interview.language, startedAt, ending]);

  // --- Agent (interviewer) turns from LiveKit stream -----------------------
  const agentTurns: Turn[] = useMemo(
    () =>
      transcriptions
        .filter((t) => t.participantInfo.identity !== localParticipant?.identity)
        .map((t) => ({
          speaker: "AGENT" as const,
          text: t.text,
          startMs: Math.max(0, t.streamInfo.timestamp - startedAt),
        })),
    [transcriptions, localParticipant?.identity, startedAt],
  );

  // Fallback candidate turns from LiveKit stream (if browser STT unsupported)
  const serverCandidateTurns: Turn[] = useMemo(
    () =>
      transcriptions
        .filter((t) => t.participantInfo.identity === localParticipant?.identity)
        .map((t) => ({
          speaker: "CANDIDATE" as const,
          text: t.text,
          startMs: Math.max(0, t.streamInfo.timestamp - startedAt),
        })),
    [transcriptions, localParticipant?.identity, startedAt],
  );

  // --- Unified chronological turn list ------------------------------------
  const turns: Turn[] = useMemo(() => {
    const candidateTurns =
      sttSupported && localCandidateTurns.length > 0
        ? localCandidateTurns
        : serverCandidateTurns;

    return [...agentTurns, ...candidateTurns].sort((a, b) => a.startMs - b.startMs);
  }, [agentTurns, localCandidateTurns, serverCandidateTurns, sttSupported]);

  const turnsRef = useRef<Turn[]>([]);
  const hardCapRequested = useRef(false);
  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  // Auto-scroll to latest speech
  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, interimCandidateText, agentState]);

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

  const requestCompletion = useCallback(async () => {
    if (ending) return;
    setEnding(true);
    setEndError(null);
    try {
      const response = await fetch(`/api/interview/${token}/complete`, { method: "POST" });
      if (!response.ok) throw new Error("The server could not confirm completion. Please try again.");
    } catch (error) {
      setEnding(false);
      setEndError(error instanceof Error ? error.message : "Could not end the interview.");
    }
  }, [ending, token]);

  // --- Hard cap ------------------------------------------------------------
  useEffect(() => {
    if (elapsed < maxDurationSeconds || hardCapRequested.current) return;
    hardCapRequested.current = true;
    void requestCompletion();
  }, [elapsed, maxDurationSeconds, requestCompletion]);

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
            onClick={() => void requestCompletion()}
          >
            End interview
          </Button>
        </div>
      </header>

      {endError && (
        <p className="bg-rose-950 px-5 py-2 text-center text-sm text-rose-200" role="alert">
          {endError}
        </p>
      )}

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

        {/* Live transcript with real-time streaming feedback */}
        <aside
          className={cn(
            "flex min-h-0 flex-col rounded-2xl bg-slate-900",
            !showTranscript && "hidden lg:flex",
          )}
        >
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-medium">Live transcript</h2>
              <span className="size-1.5 rounded-full bg-emerald-400 animate-pulse" />
            </div>
            <button
              onClick={() => setShowTranscript((v) => !v)}
              className="text-xs text-white/50 hover:text-white lg:hidden"
            >
              Hide
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {turns.length === 0 && !interimCandidateText ? (
              <p className="text-sm text-white/40">
                The interviewer will begin shortly. Your words appear here live as you speak.
              </p>
            ) : (
              <>
                {turns.map((turn, i) => (
                  <div key={i} className="text-sm">
                    <span
                      className={cn(
                        "mb-0.5 block text-xs font-medium",
                        turn.speaker === "AGENT" ? "text-indigo-300" : "text-emerald-400",
                      )}
                    >
                      {turn.speaker === "AGENT" ? "Interviewer" : "You"}
                    </span>
                    <p className="text-white/90 leading-relaxed">{turn.text}</p>
                  </div>
                ))}

                {/* Instant Real-Time Interim Speech Display */}
                {interimCandidateText && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-3 text-sm transition-all animate-pulse">
                    <span className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
                      <span className="size-2 rounded-full bg-emerald-400 animate-ping" />
                      You (speaking…)
                    </span>
                    <p className="text-white/95 leading-relaxed italic">{interimCandidateText}</p>
                  </div>
                )}

                {/* Agent speaking indicator when speech has started */}
                {agentState === "speaking" && !interimCandidateText && (
                  <div className="flex items-center gap-2 py-1 text-xs text-indigo-300 animate-pulse">
                    <span className="size-2 rounded-full bg-indigo-400 animate-ping" />
                    <span>Interviewer speaking…</span>
                  </div>
                )}

                <div ref={transcriptEndRef} />
              </>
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
