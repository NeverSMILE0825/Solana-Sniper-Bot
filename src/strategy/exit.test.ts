import assert from "node:assert/strict";
import test from "node:test";
import { nextExit, type ExitDecision, type ExitState } from "./exit.js";

const cfg = {
  stopLossBps: 1_500,
  tp1Bps: 2_500,
  tp1SellBps: 5_000,
  tp2Bps: 5_000,
  tp2SellBps: 3_000,
  trailBps: 1_000,
  maxHoldSec: 900,
  scratchAfterSec: 0,
  scratchBelowBps: 0,
};

const quiet = { now: 10_000, devSold: false, leadSold: false, graduated: false, shock: false };

function state(overrides: Partial<ExitState> = {}): ExitState {
  return {
    openedAt: 0,
    tp1Done: false,
    tp2Done: false,
    peakPriceSol: 1,
    pnlBps: 0,
    spotPriceSol: 1,
    ...overrides,
  };
}

function reason(decision: ExitDecision): string {
  return decision.kind === "hold" ? "hold" : decision.reason;
}

test("danger exits beat profit targets", () => {
  assert.equal(reason(nextExit(state({ pnlBps: 3_000 }), { ...quiet, devSold: true }, cfg)), "dev_sold");
  assert.equal(reason(nextExit(state({ pnlBps: 3_000 }), { ...quiet, shock: true }, cfg)), "sell_shock");
  assert.equal(reason(nextExit(state(), { ...quiet, graduated: true }, cfg)), "graduated");
});

test("stop, targets, trail, and time stop", () => {
  assert.equal(reason(nextExit(state({ pnlBps: -1_500 }), quiet, cfg)), "stop");
  const first = nextExit(state({ pnlBps: 5_000 }), quiet, cfg);
  assert.equal(reason(first), "tp1");
  if (first.kind !== "sell_original_bps") return;
  assert.equal(first.bps, 5_000);
  const second = nextExit(state({ pnlBps: 5_000, tp1Done: true }), quiet, cfg);
  assert.equal(reason(second), "tp2");
  assert.equal(reason(nextExit(state({ tp1Done: true, peakPriceSol: 2, spotPriceSol: 1.7 }), quiet, cfg)), "trail");
  assert.equal(nextExit(state({ tp1Done: true, peakPriceSol: 2, spotPriceSol: 1.9 }), quiet, cfg).kind, "hold");
  assert.equal(reason(nextExit(state(), { ...quiet, now: 900_000 }, cfg)), "time_stop");
});

test("a stall scratch sells a red trade and leaves a winner alone", () => {
  const scratch = { ...cfg, stopLossBps: 400, scratchAfterSec: 8, scratchBelowBps: 150, maxHoldSec: 35 };
  assert.equal(reason(nextExit(state({ pnlBps: -200 }), { ...quiet, now: 8_000 }, scratch)), "no_momentum");
  assert.equal(nextExit(state({ pnlBps: -200 }), { ...quiet, now: 7_000 }, scratch).kind, "hold");
  assert.equal(nextExit(state({ pnlBps: -100 }), { ...quiet, now: 8_000 }, scratch).kind, "hold");
  assert.equal(nextExit(state({ pnlBps: -200, tp1Done: true }), { ...quiet, now: 8_000 }, scratch).kind, "hold");
  assert.equal(reason(nextExit(state({ pnlBps: -500 }), { ...quiet, now: 8_000 }, scratch)), "stop");
});
