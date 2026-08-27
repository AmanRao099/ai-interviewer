"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, CardBody, Select } from "@/components/ui";
import { cn } from "@/lib/utils";

export interface DeviceCheckResult {
  camera: boolean;
  microphone: boolean;
  speakerTested: boolean;
  videoDeviceId?: string;
  audioDeviceId?: string;
}

type PermissionState = "idle" | "requesting" | "granted" | "denied" | "unsupported";

/**
 * Pre-interview hardware check.
 *
 * The point is not decoration — a candidate who discovers a dead microphone
 * three questions in has lost their interview. Nothing here lets them continue
 * until we have seen actual audio frames above the noise floor.
 */
export function DeviceCheck({
  brandColor,
  onReady,
}: {
  brandColor: string;
  onReady: (result: DeviceCheckResult) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const [permission, setPermission] = useState<PermissionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [heardAudio, setHeardAudio] = useState(false);
  const [speakerTested, setSpeakerTested] = useState(false);

  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [videoDeviceId, setVideoDeviceId] = useState<string>("");
  const [audioDeviceId, setAudioDeviceId] = useState<string>("");

  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void audioContextRef.current?.close().catch(() => {});
    audioContextRef.current = null;
  }, []);

  /** Drives the level bar and, more importantly, proves the mic emits signal. */
  const meter = useCallback((stream: MediaStream) => {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
    audioContextRef.current = ctx;

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);

    const tick = () => {
      if (ctx.state === "suspended") {
        void ctx.resume();
      }
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const sample of data) {
        peak = Math.max(peak, Math.abs(sample - 128) / 128);
      }
      setLevel(peak);
      // Threshold set to 0.015 so any real vocal sound passes, but dead mics stay blocked.
      if (peak > 0.015) setHeardAudio(true);
      rafRef.current = requestAnimationFrame(tick);
    };
    tick();
  }, []);

  const start = useCallback(
    async (video?: string, audio?: string) => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setPermission("unsupported");
        setError("This browser can't access your camera. Try Chrome, Edge, or Safari.");
        return;
      }

      setPermission("requesting");
      setError(null);
      stop();

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: video ? { deviceId: { exact: video } } : { width: 1280, height: 720 },
          audio: audio
            ? { deviceId: { exact: audio }, echoCancellation: true, noiseSuppression: true }
            : { echoCancellation: true, noiseSuppression: true },
        });

        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;

        // Device labels are only populated after permission is granted.
        const devices = await navigator.mediaDevices.enumerateDevices();
        setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
        setAudioDevices(devices.filter((d) => d.kind === "audioinput"));

        const activeVideo = stream.getVideoTracks()[0]?.getSettings().deviceId;
        const activeAudio = stream.getAudioTracks()[0]?.getSettings().deviceId;
        if (activeVideo) setVideoDeviceId(activeVideo);
        if (activeAudio) setAudioDeviceId(activeAudio);

        meter(stream);
        setPermission("granted");
      } catch (err) {
        setPermission("denied");
        setError(explainMediaError(err));
      }
    },
    [meter, stop],
  );

  useEffect(() => {
    return stop;
  }, [stop]);

  const playTestTone = () => {
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 440;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.65);
    setSpeakerTested(true);
    setTimeout(() => void ctx.close().catch(() => {}), 1000);
  };

  const ready = permission === "granted" && heardAudio && speakerTested;

  return (
    <Card className="w-full max-w-3xl">
      <CardBody className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold">Check your camera and microphone</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Everything below has to pass before you start. It takes about thirty seconds.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <div className="relative aspect-video overflow-hidden rounded-xl bg-slate-900">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="size-full scale-x-[-1] object-cover"
            />
            {permission !== "granted" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-slate-300">
                  {permission === "requesting"
                    ? "Waiting for permission…"
                    : "We need access to your camera and microphone."}
                </p>
                <Button
                  onClick={() => void start()}
                  loading={permission === "requesting"}
                  style={{ backgroundColor: brandColor }}
                >
                  Allow access
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-4">
            <CheckRow ok={permission === "granted"} label="Camera connected" />

            <div>
              <CheckRow
                ok={heardAudio}
                label={heardAudio ? "Microphone picking up sound" : "Say something out loud"}
              />
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className="h-full rounded-full transition-[width] duration-75"
                  style={{
                    width: `${Math.min(100, level * 220)}%`,
                    backgroundColor: heardAudio ? "#10b981" : brandColor,
                  }}
                />
              </div>
            </div>

            <div>
              <CheckRow ok={speakerTested} label="Speakers working" />
              <Button variant="outline" size="sm" className="mt-2" onClick={playTestTone}>
                Play test sound
              </Button>
            </div>

            {permission === "granted" && (
              <div className="space-y-3 pt-2">
                {videoDevices.length > 1 && (
                  <Select
                    value={videoDeviceId}
                    onChange={(e) => {
                      setVideoDeviceId(e.target.value);
                      void start(e.target.value, audioDeviceId || undefined);
                    }}
                    aria-label="Camera"
                  >
                    {videoDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || "Camera"}
                      </option>
                    ))}
                  </Select>
                )}
                {audioDevices.length > 1 && (
                  <Select
                    value={audioDeviceId}
                    onChange={(e) => {
                      setAudioDeviceId(e.target.value);
                      setHeardAudio(false);
                      void start(videoDeviceId || undefined, e.target.value);
                    }}
                    aria-label="Microphone"
                  >
                    {audioDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || "Microphone"}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            )}
          </div>
        </div>

        {error && (
          <p className="rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:bg-rose-950 dark:text-rose-300">
            {error}
          </p>
        )}

        <div className="flex items-center justify-between gap-4 border-t border-slate-200 pt-5 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {ready ? "You're all set." : "Complete every check to continue."}
          </p>
          <Button
            size="lg"
            disabled={!ready}
            style={ready ? { backgroundColor: brandColor } : undefined}
            onClick={() => {
              stop();
              onReady({
                camera: true,
                microphone: true,
                speakerTested,
                videoDeviceId: videoDeviceId || undefined,
                audioDeviceId: audioDeviceId || undefined,
              });
            }}
          >
            Continue
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

function CheckRow({ ok, label }: { ok: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2.5 text-sm">
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white",
          ok ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-700",
        )}
        aria-hidden
      >
        {ok ? "✓" : ""}
      </span>
      <span className={ok ? "" : "text-slate-500 dark:text-slate-400"}>{label}</span>
    </div>
  );
}

function explainMediaError(err: unknown): string {
  if (!(err instanceof Error)) return "Could not access your camera or microphone.";

  switch (err.name) {
    case "NotAllowedError":
      return "Access was blocked. Click the camera icon in your browser's address bar, allow camera and microphone, then try again.";
    case "NotFoundError":
      return "No camera or microphone was found. Connect one and try again.";
    case "NotReadableError":
      return "Your camera or microphone is being used by another app. Close it (Zoom, Teams, Meet) and try again.";
    case "OverconstrainedError":
      return "That device isn't available. Pick a different one.";
    default:
      return err.message || "Could not access your camera or microphone.";
  }
}
