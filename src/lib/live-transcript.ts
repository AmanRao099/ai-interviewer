export type LiveTurn = {
  id: string;
  speaker: "AGENT" | "CANDIDATE";
  text: string;
  startMs: number;
};

type TranscriptStream = {
  text: string;
  participantInfo: { identity: string };
  streamInfo: { id: string; timestamp: number; attributes?: Record<string, string> };
};

export function updateLiveTurns(
  previous: LiveTurn[],
  streams: TranscriptStream[],
  candidateIdentity: string | undefined,
  startedAt: number,
): LiveTurn[] {
  const existing = new Map(previous.map((turn) => [turn.id, turn]));
  return streams.map((stream) => {
    const segment = stream.streamInfo.attributes?.["lk.segment_id"] ?? stream.streamInfo.id;
    const id = `${stream.participantInfo.identity}:${segment}`;
    return {
      id,
      speaker: stream.participantInfo.identity === candidateIdentity
        ? "CANDIDATE" as const : "AGENT" as const,
      text: stream.text,
      // The final result has a new stream timestamp but is still the same utterance.
      startMs: existing.get(id)?.startMs ?? Math.max(0, stream.streamInfo.timestamp - startedAt),
    };
  }).sort((a, b) => a.startMs - b.startMs);
}
