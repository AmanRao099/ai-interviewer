import assert from "node:assert/strict";
import test from "node:test";
import {
  createProcessingLease,
  hasFreshProcessingLease,
  WEBHOOK_LEASE_MS,
} from "./webhook-lease";

test("a current webhook processing lease is busy", () => {
  const now = new Date("2026-08-27T10:00:00.000Z");
  assert.equal(hasFreshProcessingLease(createProcessingLease(now), now.getTime()), true);
});

test("a crashed webhook worker can be reclaimed after the lease", () => {
  const started = new Date("2026-08-27T10:00:00.000Z");
  const later = started.getTime() + WEBHOOK_LEASE_MS;
  assert.equal(hasFreshProcessingLease(createProcessingLease(started), later), false);
});

test("handler errors are retryable rather than treated as processing leases", () => {
  assert.equal(hasFreshProcessingLease("database unavailable"), false);
  assert.equal(hasFreshProcessingLease(null), false);
});
