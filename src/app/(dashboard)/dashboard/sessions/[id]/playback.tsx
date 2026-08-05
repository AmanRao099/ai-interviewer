"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn, formatDuration } from "@/lib/utils";

export interface PlaybackTurn {
  index: number;
  speaker: "AGENT" | "CANDIDATE" | "SYSTEM";
  text: string;
  startMs: number;
  endMs: number | null;
  interrupted: boolean;
}

/**
 * Recording + transcript, two-way synced.
 *
 * Clicking a line seeks the video; playing the video highlights and scrolls to
 * the active line. Auto-scroll suspends while the reviewer scrolls manually,
 * otherwise reading the transcript ahead of playback is impossible.
 */
export function Playback({
  recordingUrl,
  turns,
}: {
  recordingUrl: string | null;
  turns: PlaybackTurn[];
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  const [currentMs, setCurrentMs] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);

  const activeIndex = turns.findLastIndex((t) => t.startMs <= currentMs);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onTime = () => setCurrentMs(video.currentTime * 1000);
    video.addEventListener("timeupdate", onTime);
    return () => video.removeEventListener("timeupdate", onTime);
  }, []);

  useEffect(() => {
    if (!autoScroll) return;
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex, autoScroll]);

  const seek = useCallback((ms: number) => {
    const video = videoRef.current;
    if (!video) {
      setCurrentMs(ms);
      return;
    }
    video.currentTime = ms / 1000;
    void video.play().catch(() => {});
  }, []);

  return (
    <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
      <div className="overflow-hidden rounded-xl bg-slate-900">
        {recordingUrl ? (
          <video
            ref={videoRef}
            src={recordingUrl}
            controls
            playsInline
            className="aspect-video w-full"
          />
        ) : (
          <div className="flex aspect-video items-center justify-center px-6 text-center text-sm text-white/50">
            No recording available for this session. The transcript below is complete.
          </div>
        )}
      </div>

      <div className="flex max-h-[70vh] min-h-80 flex-col rounded-xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
          <h3 className="text-sm font-semibold">Transcript</h3>
          <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="size-3.5"
            />
            Follow playback
          </label>
        </div>

        <div ref={listRef} className="flex-1 space-y-1 overflow-y-auto p-2">
          {turns.length === 0 ? (
            <p className="p-4 text-sm text-slate-500">No transcript was captured.</p>
          ) : (
            turns.map((turn, i) => (
              <button
                key={turn.index}
                ref={i === activeIndex ? activeRef : undefined}
                onClick={() => seek(turn.startMs)}
                className={cn(
                  "block w-full rounded-lg px-3 py-2 text-left transition-colors",
                  i === activeIndex
                    ? "bg-brand-50 dark:bg-brand-900/30"
                    : "hover:bg-slate-50 dark:hover:bg-slate-800/50",
                )}
              >
                <span className="flex items-baseline gap-2">
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">
                    {formatDuration(turn.startMs)}
                  </span>
                  <span
                    className={cn(
                      "text-[11px] font-medium uppercase tracking-wide",
                      turn.speaker === "CANDIDATE"
                        ? "text-brand-600 dark:text-brand-400"
                        : "text-slate-500",
                    )}
                  >
                    {turn.speaker === "CANDIDATE"
                      ? "Candidate"
                      : turn.speaker === "AGENT"
                        ? "Interviewer"
                        : "System"}
                  </span>
                  {turn.interrupted && (
                    <span className="text-[11px] text-amber-600">interrupted</span>
                  )}
                </span>
                <span className="mt-0.5 block text-sm text-slate-700 dark:text-slate-200">
                  {turn.text}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

/** Deep-links the reviewer from a question breakdown into the recording. */
export function SeekLink({ startMs, label }: { startMs: number; label?: string }) {
  return (
    <button
      onClick={() => {
        const video = document.querySelector("video");
        if (!video) return;
        video.currentTime = startMs / 1000;
        video.scrollIntoView({ behavior: "smooth", block: "center" });
        void video.play().catch(() => {});
      }}
      className="font-mono text-xs text-brand-600 hover:underline dark:text-brand-400"
    >
      {label ?? `Jump to ${formatDuration(startMs)}`}
    </button>
  );
}
