import assert from "node:assert/strict";
import test from "node:test";
import type { Config } from "../config.js";
import { assessGate, type GateInput } from "./gates.js";
import { modeProfile, parseMode } from "./modes.js";

test("mode names", () => {
  assert.equal(parseMode(undefined), "conservative");
  assert.equal(parseMode("scalp"), "scalping");
  assert.throws(() => parseMode("yolo"));
});

test("scalping is built to take more trades than the conservative profile", () => {
  const conservative = modeProfile("conservative");
  const scalping = modeProfile("scalping");
  assert.equal(scalping.allowMayhem, true);
  assert.equal(conservative.allowMayhem, false);
  assert.ok(scalping.maxPositions > conservative.maxPositions);
  assert.ok(scalping.minAgeSec < conservative.minAgeSec);
  assert.ok(scalping.minUniqueBuyers < conservative.minUniqueBuyers);
  assert.ok(scalping.maxHoldSec < conservative.maxHoldSec);
  assert.ok(scalping.simSizeSol < conservative.simSizeSol);
});

test("a scalp accepts a young mayhem coin with one buyer", () => {
  const profile = modeProfile("scalping");
  const cfg = {
    minAgeSec: profile.minAgeSec,
    maxWatchSec: profile.maxWatchSec,
    minProgressBps: profile.minProgressPct * 100,
    maxProgressBps: profile.maxProgressPct * 100,
    minUniqueBuyers: profile.minUniqueBuyers,
    maxTopBuyerBps: profile.maxTopBuyerPct * 100,
    bundleNonCreatorBuyers: profile.bundleNonCreatorBuyers,
    allowMayhem: profile.allowMayhem,
    allowLeadSold: profile.allowLeadSold,
  } as Config;
  const input: GateInput = {
    ageSec: 6,
    quoteIsSol: true,
    mayhem: true,
    complete: false,
    devSold: false,
    leadSold: true,
    sameSlotNonCreatorBuyers: 3,
    progressBps: 0,
    uniqueBuyers: 1,
    topBuyerShareBps: 10_000,
  };
  assert.deepEqual(assessGate(input, cfg), { action: "ready" });
  assert.equal(assessGate({ ...input, devSold: true }, cfg).action, "reject");
  assert.equal(assessGate({ ...input, quoteIsSol: false }, cfg).action, "reject");
});
