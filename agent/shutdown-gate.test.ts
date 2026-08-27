import assert from "node:assert/strict";
import test from "node:test";
import { ShutdownGate } from "./shutdown-gate.js";

test("shutdown is idempotent within one interview", () => {
  const gate = new ShutdownGate();
  assert.equal(gate.begin(), true);
  assert.equal(gate.begin(), false);
});

test("one interview does not block another interview shutdown", () => {
  const first = new ShutdownGate();
  const second = new ShutdownGate();
  assert.equal(first.begin(), true);
  assert.equal(second.begin(), true);
});
