import assert from "node:assert/strict";
import test from "node:test";
import type { ExitDecision } from "./exit.js";
import type { GateDecision } from "./gates.js";
import { decideLab, LAB_PROFILES, nextLabExit, type LabInput } from "./lab.js";

function reason(decision: GateDecision | ExitDecision): string {
  return "reason" in decision ? decision.reason : "";
}

const selective = LAB_PROFILES[0];
const scalper = LAB_PROFILES[1];
const launch = LAB_PROFILES[2];

function input(overrides: Partial<LabInput> = {}): LabInput {
  return {
    ageMs: 8_000,
    firstTradeAgeMs: 4_000,
    unrelatedBuyers: 6,
    netInflow: 1_000_000_000n,
    quoteIsSol: true,
    complete: false,
    devSold: false,
    impactBps: 20,
    sellReady: true,
    markBps: -100,
    ...overrides,
  };
}

test("selective waits for age, buyers, and net buying, then takes the coin", () => {
  assert.equal(reason(decideLab(selective, input({ ageMs: 2_999 }))), "too_young");
  assert.equal(reason(decideLab(selective, input({ unrelatedBuyers: 4 }))), "few_buyers");
  assert.equal(reason(decideLab(selective, input({ netInflow: 0n }))), "thin_bid");
  assert.equal(decideLab(selective, input({ ageMs: 30_001, unrelatedBuyers: 4 })).action, "reject");
  assert.deepEqual(decideLab(selective, input()), { action: "ready" });
  assert.equal(reason(decideLab(selective, input({ impactBps: 101 }))), "price_impact");
  assert.equal(reason(decideLab(scalper, input({ markBps: -300 }))), "fee_floor");
  assert.equal(decideLab(selective, input({ devSold: true })).action, "reject");
});

test("launch age starts at the first trade and the exit is a single full sell", () => {
  assert.equal(reason(decideLab(launch, input({ firstTradeAgeMs: null }))), "no_trade");
  assert.equal(reason(decideLab(launch, input({ firstTradeAgeMs: 500 }))), "too_young");
  assert.deepEqual(decideLab(launch, input({ firstTradeAgeMs: 1_500, impactBps: 40 })), { action: "ready" });
  assert.equal(reason(decideLab(launch, input({ firstTradeAgeMs: 1_500, impactBps: 51 }))), "price_impact");
  const hit = nextLabExit({ openedAt: 0, tp1Done: false, tp2Done: false, pnlBps: 600 }, { now: 500, devSold: false, graduated: false }, launch);
  assert.equal(hit.kind, "sell_all");
  assert.equal(reason(nextLabExit({ openedAt: 0, tp1Done: false, tp2Done: false, pnlBps: 100 }, { now: 2_000, devSold: false, graduated: false }, launch)), "time_stop");
});

test("the scalper clips half at the first target and the stop beats the target", () => {
  const first = nextLabExit({ openedAt: 0, tp1Done: false, tp2Done: false, pnlBps: 400 }, { now: 500, devSold: false, graduated: false }, scalper);
  assert.equal(first.kind, "sell_original_bps");
  if (first.kind === "sell_original_bps") assert.equal(first.bps, 5_000);
  const second = nextLabExit({ openedAt: 0, tp1Done: true, tp2Done: false, pnlBps: 800 }, { now: 800, devSold: false, graduated: false }, scalper);
  assert.equal(second.kind, "sell_original_bps");
  if (second.kind === "sell_original_bps") assert.equal(second.bps, 5_000);
  assert.equal(
    reason(nextLabExit({ openedAt: 0, tp1Done: false, tp2Done: false, pnlBps: -300 }, { now: 100, devSold: false, graduated: false }, scalper)),
    "stop",
  );
  assert.equal(
    reason(nextLabExit({ openedAt: 0, tp1Done: false, tp2Done: false, pnlBps: 900 }, { now: 3_000, devSold: false, graduated: false }, scalper)),
    "time_stop",
  );
});
