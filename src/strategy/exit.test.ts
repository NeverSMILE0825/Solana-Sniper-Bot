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
    tp3Done: false,
    defenseStage: 0,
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

test("scale-out clips a winner and only flattens the runner on the trail", () => {
  const scale = {
    ...cfg,
    scaleOut: true,
    stopLossBps: 600,
    tp1Bps: 600,
    tp1SellBps: 2_000,
    tp2Bps: 1_200,
    tp2SellBps: 3_000,
    trailBps: 800,
    scratchAfterSec: 8,
    scratchBelowBps: 150,
    maxHoldSec: 75,
  };
  const first = nextExit(state({ pnlBps: 600 }), quiet, scale);
  assert.equal(first.kind, "sell_original_bps");
  if (first.kind === "sell_original_bps") assert.equal(first.bps, 2_000);
  assert.equal(reason(first), "tp1");
  const lead = nextExit(state({ pnlBps: 200 }), { ...quiet, leadSold: true }, scale);
  assert.equal(lead.kind, "sell_original_bps");
  if (lead.kind === "sell_original_bps") assert.equal(lead.bps, 4_000);
  const shock = nextExit(state({ pnlBps: -100 }), { ...quiet, shock: true }, scale);
  assert.equal(reason(shock), "shock_cut");
  assert.equal(reason(nextExit(state({ pnlBps: -700 }), { ...quiet, shock: true }, scale)), "sell_shock");
  assert.equal(reason(nextExit(state({ pnlBps: -200 }), { ...quiet, now: 8_000 }, scale)), "scratch");
  assert.equal(reason(nextExit(state({ pnlBps: -400, defenseStage: 1 }), quiet, scale)), "stop_scale");
  assert.equal(reason(nextExit(state({ pnlBps: -600 }), quiet, scale)), "stop");
  assert.equal(
    nextExit(state({ tp1Done: true, peakPriceSol: 2, spotPriceSol: 1.7 }), quiet, scale).kind,
    "hold",
  );
  assert.equal(
    reason(nextExit(state({ tp2Done: true, peakPriceSol: 2, spotPriceSol: 1.7 }), quiet, scale)),
    "trail",
  );
});
