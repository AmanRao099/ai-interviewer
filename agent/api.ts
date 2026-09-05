import { jobSchema, type PendingTurn } from "./types.js";

async function post(path: string, body: unknown): Promise<Response> {
  const base = process.env.APP_INTERNAL_URL;
  const secret = process.env.INTERNAL_API_SECRET;
  if (!base || !secret) throw new Error("Internal API configuration is required");
  return fetch(`${base.replace(/\/$/, "")}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000), redirect: "error",
  });
}

export async function fetchAgentConfig(sessionId: string, roomName: string, roomSid: string, jobId: string) {
  const response = await post("/api/internal/agent-config", { sessionId, roomName, roomSid, jobId });
  if (!response.ok) throw new Error(`Agent configuration rejected (${response.status})`);
  return jobSchema.parse(await response.json());
}

export async function finalizeTranscript(sessionId: string, roomSid: string, jobId: string) {
  const response = await post("/api/internal/transcript-finalize", { sessionId, roomSid, jobId });
  if (!response.ok) throw new Error(`Transcript finalization rejected (${response.status})`);
}

export async function flushTurns(sessionId: string, turns: PendingTurn[], questionsAsked?: number, roomSid?: string, jobId?: string): Promise<boolean> {
  if (!turns.length) return true;
  try {
    const response = await post("/api/internal/transcript", { sessionId, roomSid, jobId, turns, questionsAsked });
    if (!response.ok) console.error(`[agent] transcript flush rejected (${response.status})`);
    return response.ok;
  } catch (error) { console.error("[agent] transcript flush failed", error); return false; }
}
