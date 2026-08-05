import type { PendingTurn } from "./types.js";

/**
 * Thin client for the Next.js internal API. The agent worker has no database
 * access of its own — all persistence goes through bearer-authenticated
 * endpoints so the worker can be deployed anywhere without DB credentials.
 */

const BASE = (process.env.APP_INTERNAL_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SECRET = process.env.INTERNAL_API_SECRET ?? "";

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${SECRET}`,
    },
    body: JSON.stringify(body),
  });
}

/**
 * Flushes buffered turns. Failures are logged, not thrown — losing a transcript
 * batch must never take down a live interview, and the browser fallback buffer
 * covers the gap.
 */
export async function flushTurns(
  sessionId: string,
  turns: PendingTurn[],
  questionsAsked?: number,
): Promise<boolean> {
  if (turns.length === 0) return true;

  try {
    const res = await post("/api/internal/transcript", { sessionId, turns, questionsAsked });
    if (!res.ok) {
      console.error(`[agent] transcript flush failed: ${res.status} ${await res.text()}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error("[agent] transcript flush error", error);
    return false;
  }
}

/**
 * Belt-and-braces evaluation trigger. The LiveKit `room_finished` webhook is
 * the primary path; this fires on a clean agent-initiated end so the report
 * starts generating without waiting for the room to time out.
 */
export async function triggerEvaluation(sessionId: string): Promise<void> {
  try {
    const res = await post("/api/internal/evaluate", { sessionId });
    if (!res.ok) {
      console.error(`[agent] evaluation trigger failed: ${res.status}`);
    }
  } catch (error) {
    console.error("[agent] evaluation trigger error", error);
  }
}
