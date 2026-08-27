import assert from "node:assert/strict";
import test from "node:test";
import { FlushQueue } from "./flush-queue.js";

test("final flush waits for an active flush and drains turns added during it", async () => {
  const queue = new FlushQueue<number>();
  const batches: number[][] = [];
  let releaseFirst!: () => void;
  const firstPending = new Promise<void>((resolve) => { releaseFirst = resolve; });

  queue.push(1);
  const periodic = queue.flush(async (batch) => {
    batches.push(batch);
    await firstPending;
    return true;
  });
  queue.push(2);
  const final = queue.flush(async (batch) => {
    batches.push(batch);
    return true;
  }, true);

  releaseFirst();
  await Promise.all([periodic, final]);
  assert.deepEqual(batches, [[1], [2]]);
  assert.equal(queue.length, 0);
});

test("a failed batch remains queued for retry", async () => {
  const queue = new FlushQueue<number>();
  queue.push(1);
  await queue.flush(async () => false, true);
  assert.equal(queue.length, 1);
  await queue.flush(async () => true, true);
  assert.equal(queue.length, 0);
});
