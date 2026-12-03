import assert from "node:assert/strict";
import test from "node:test";
import type { Config } from "../config.js";
import { assessGate, type GateInput } from "./gates.js";

const cfg = {
  minAgeSec: 60,
  maxWatchSec: 1_200,
  minProgressBps: 1_500,
  maxProgressBps: 7_000,
  minUniqueBuyers: 8,
  maxTopBuyerBps: 4_000,
  bundleNonCreatorBuyers: 2,
} as Config;

function input(overrides: Partial<GateInput> = {}): GateInput {
  return {
    ageSec: 90,
    quoteIsSol: true,
    mayhem: false,
    complete: false,
    devSold: false,
    leadSold: false,
    sameSlotNonCreatorBuyers: 0,
    progressBps: 2_000,
    uniqueBuyers: 10,
    topBuyerShareBps: 1_000,
    ...overrides,
  };
}

test("a clean coin in the band is ready", () => {
  assert.deepEqual(assessGate(input(), cfg), { action: "ready" });
});

function reason(input: GateInput): string {
  const decision = assessGate(input, cfg);
  return decision.action === "ready" ? "ready" : decision.reason;
}

test("structural failures reject immediately", () => {
  assert.equal(assessGate(input({ quoteIsSol: false }), cfg).action, "reject");
  assert.equal(reason(input({ mayhem: true })), "mayhem");
  assert.equal(reason(input({ devSold: true })), "dev_sold");
  assert.equal(reason(input({ sameSlotNonCreatorBuyers: 2 })), "bundled");
  assert.equal(reason(input({ progressBps: 8_000 })), "progress_too_high");
});

test("a young or thin coin waits, then expires with that reason", () => {
  assert.equal(reason(input({ ageSec: 10 })), "too_young");
  assert.equal(reason(input({ progressBps: 500 })), "progress_too_low");
  assert.equal(reason(input({ ageSec: 1_200, progressBps: 500 })), "progress_too_low");
  assert.equal(reason(input({ ageSec: 1_200 })), "watch_expired");
  assert.equal(reason(input({ leadSold: true })), "lead_buyer_sold");
  assert.equal(reason(input({ ageSec: 10, leadSold: true })), "too_young");
});
