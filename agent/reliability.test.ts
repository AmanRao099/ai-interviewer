import assert from "node:assert/strict";
import { test } from "node:test";
import { FlushQueue } from "./flush-queue.js";
import { QuestionTimeline } from "./question-timeline.js";
import { InputTurnClock } from "./input-turn-clock.js";
import { ShutdownGate } from "./shutdown-gate.js";
import { validateAgentEnv } from "./env.js";
import { flushTurns, finalizeTranscript } from "./api.js";

test("delayed answers and followups remain attached to their original question", () => {
  const timeline = new QuestionTimeline();
  timeline.mark("q1", 100);
  timeline.mark("q1", 200); // follow-up
  timeline.mark("q2", 300);
  assert.equal(timeline.questionAt(250), "q1");
  assert.equal(timeline.questionAt(350), "q2");
  assert.equal(timeline.questionAt(0), null);
  const clock = new InputTurnClock();
  clock.start(250);
  clock.transcribed("delayed-q1", 400);
  assert.equal(timeline.questionAt(clock.take("delayed-q1")!), "q1");
  assert.equal(clock.take("delayed-q1"), undefined);
});

test("provider failure retains transcripts and final drain serializes concurrent writes", async () => {
  const queue = new FlushQueue<number>();
  queue.push(1);
  await queue.flush(async () => { throw new Error("network failed"); });
  assert.equal(queue.length, 1);
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const delivered: number[] = [];
  const first = queue.flush(async (batch) => { await barrier; delivered.push(...batch); return true; });
  queue.push(2);
  const final = queue.flush(async (batch) => { delivered.push(...batch); return true; }, true);
  release();
  await Promise.all([first, final]);
  assert.deepEqual(delivered, [1, 2]);
  assert.equal(queue.length, 0);
});

test("competing shutdown callbacks have one winner", () => {
  const gate = new ShutdownGate();
  assert.equal(gate.begin(), true);
  assert.equal(gate.begin(), false);
});

test("standalone agent fails fast with missing provider/internal configuration", () => {
  assert.throws(() => validateAgentEnv({}));
});

test("internal transport authenticates, forbids redirects and retries failed transcript writes", async () => {
  const originalFetch = globalThis.fetch;
  const originalUrl = process.env.APP_INTERNAL_URL;
  const originalSecret = process.env.INTERNAL_API_SECRET;
  process.env.APP_INTERNAL_URL = "https://app.example.test";
  process.env.INTERNAL_API_SECRET = "test-secret";
  const requests: RequestInit[] = [];
  globalThis.fetch = async (_input, init) => { requests.push(init!); return new Response("", { status: requests.length === 1 ? 503 : 200 }); };
  try {
    const turn = { index: 0, speaker: "CANDIDATE" as const, text: "Answer", startMs: 0, endMs: 100, questionSpecId: "q1" };
    assert.equal(await flushTurns("s", [turn], 1, "room", "job"), false);
    assert.equal(await flushTurns("s", [turn], 1, "room", "job"), true);
    await finalizeTranscript("s", "room", "job");
    for (const req of requests) {
      assert.equal(new Headers(req.headers).get("authorization"), "Bearer test-secret");
      assert.equal(req.redirect, "error");
      assert.equal(JSON.parse(String(req.body)).roomSid, "room");
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.APP_INTERNAL_URL; else process.env.APP_INTERNAL_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.INTERNAL_API_SECRET; else process.env.INTERNAL_API_SECRET = originalSecret;
  }
});
