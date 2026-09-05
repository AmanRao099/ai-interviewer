import "server-only";
import {
  AccessToken,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  RoomAgentDispatch,
  RoomServiceClient,
  S3Upload,
  WebhookReceiver,
  type VideoGrant,
} from "livekit-server-sdk";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { requireLiveKit, serverEnv } from "@/lib/env";
import { publicRoomMetadata } from "@/lib/access-policy";

/**
 * LiveKit control plane. The SFU is reached over `wss://` by clients, but the
 * server-side REST clients need the `https://` form of the same host.
 */
function httpUrl(): string {
  return requireLiveKit().url.replace(/^ws/, "http");
}

export function roomService(): RoomServiceClient {
  const lk = requireLiveKit();
  return new RoomServiceClient(httpUrl(), lk.apiKey, lk.apiSecret);
}

export function egressService(): EgressClient {
  const lk = requireLiveKit();
  return new EgressClient(httpUrl(), lk.apiKey, lk.apiSecret);
}

export function webhookReceiver(): WebhookReceiver {
  const lk = requireLiveKit();
  return new WebhookReceiver(lk.apiKey, lk.apiSecret);
}

export function roomNameForSession(sessionId: string): string {
  return `interview-${sessionId}`;
}

/**
 * Everything the agent worker needs to conduct this specific interview.
 * Returned only by the authenticated internal agent configuration endpoint.
 * Never serialize this structure into LiveKit metadata or a browser response.
 */
export interface RoomJobContext {
  sessionId: string;
  roomSid: string;
  jobId: string;
  sessionStartedAt: number;
  templateId: string;
  nextTranscriptIndex: number;
  candidateName: string;
  roleTitle: string;
  jobDescription: string;
  requiredSkills: string[];
  competencies: Array<{ key: string; label: string; description?: string }>;
  systemPrompt: string;
  greeting?: string | null;
  closingRemark?: string | null;
  voiceId: string;
  language: string;
  durationMinutes: number;
  maxDurationMinutes: number;
  allowFollowUps: boolean;
  maxFollowUpsPerQ: number;
  interruptible: boolean;
  questions: Array<{
    id: string;
    order: number;
    kind: string;
    prompt: string;
    followUpHints: string[];
    timeBudgetSec: number;
    required: boolean;
    // expectedRubric is deliberately NOT sent — the agent must never be able to
    // leak the ideal answer to the candidate. Evaluation reads it from the DB.
  }>;
}

/**
 * Creates (idempotently) the room with public identifiers only.
 * `emptyTimeout` gives the candidate a grace period before the room dies;
 * `maxParticipants` is 3 to allow candidate + agent + one silent observer.
 */
export async function ensureInterviewRoom(
  roomName: string,
  sessionId: string,
): Promise<{ sid: string }> {
  const svc = roomService();
  const [existing] = await svc.listRooms([roomName]);
  if (existing) {
    await svc.updateRoomMetadata(roomName, publicRoomMetadata(sessionId));
    return { sid: existing.sid };
  }

  const room = await svc.createRoom({
    name: roomName,
    emptyTimeout: 300,
    departureTimeout: 60,
    maxParticipants: 3,
    metadata: publicRoomMetadata(sessionId),
    agents: [
      new RoomAgentDispatch({
        agentName: "",
      }) as unknown as RoomAgentDispatch,
    ],
  });
  return { sid: room.sid };
}

/** Short-lived join token for the candidate. Publish + subscribe, no admin. */
export async function candidateToken(opts: {
  roomName: string;
  identity: string;
  name: string;
  ttlSeconds: number;
}): Promise<string> {
  const lk = requireLiveKit();
  const at = new AccessToken(lk.apiKey, lk.apiSecret, {
    identity: opts.identity,
    name: opts.name,
    ttl: opts.ttlSeconds,
  });

  const grant: VideoGrant = {
    room: opts.roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    // Candidate must not be able to reconfigure the room or kick the agent.
    roomAdmin: false,
    roomCreate: false,
  };
  at.addGrant(grant);

  return at.toJwt();
}

/** Read-only token so a recruiter can silently observe a live interview. */
export async function observerToken(opts: {
  roomName: string;
  identity: string;
  name: string;
}): Promise<string> {
  const lk = requireLiveKit();
  const at = new AccessToken(lk.apiKey, lk.apiSecret, {
    identity: `observer-${opts.identity}`,
    name: opts.name,
    ttl: 3600,
  });
  at.addGrant({
    room: opts.roomName,
    roomJoin: true,
    canPublish: false,
    canSubscribe: true,
    canPublishData: false,
    hidden: true,
  });
  return at.toJwt();
}

/**
 * Starts room-composite recording to S3-compatible storage.
 * Returns null when storage is not configured — recording is optional and must
 * never block an interview from starting.
 */
export async function startRecording(
  roomName: string,
  sessionId: string,
  roomSid: string,
): Promise<string | null> {
  const env = serverEnv();
  if (!env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) return null;

  const output = new EncodedFileOutput({
    fileType: EncodedFileType.MP4,
    filepath: `sessions/${sessionId}/${roomSid}.mp4`,
    output: {
      case: "s3",
      value: new S3Upload({
        bucket: env.S3_BUCKET,
        region: env.S3_REGION ?? "us-east-1",
        accessKey: env.S3_ACCESS_KEY,
        secret: env.S3_SECRET_KEY,
        ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
      }),
    },
  });

  const info = await egressService().startRoomCompositeEgress(roomName, output, {
    layout: "speaker",
    audioOnly: false,
  });
  return info.egressId;
}

export async function stopRecording(egressId: string): Promise<void> {
  try {
    await egressService().stopEgress(egressId);
  } catch {
    // Egress already ended when the room closed — expected on the normal path.
  }
}

export async function recordingSignedUrl(objectKey: string): Promise<string> {
  const env = serverEnv();
  if (!env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) {
    throw new Error("Recording storage is not configured");
  }
  const client = new S3Client({
    region: env.S3_REGION ?? "us-east-1",
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
  });
  return getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: objectKey }),
    { expiresIn: 600 },
  );
}

/** Force-closes a room, e.g. when the duration cap is hit. */
export async function closeRoom(roomName: string): Promise<boolean> {
  try {
    await roomService().deleteRoom(roomName);
    return true;
  } catch (error) {
    // Verify absence instead of treating provider/network errors as successful deletion.
    console.warn("[room] deletion failed", error);
    const rooms = await roomService().listRooms([roomName]);
    return rooms.length === 0;
  }
}
