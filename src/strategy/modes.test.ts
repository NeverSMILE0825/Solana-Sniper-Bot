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

test("scalping risks more per fill and gets out faster than the conservative profile", () => {
  const conservative = modeProfile("conservative");
  const scalping = modeProfile("scalping");
  assert.equal(scalping.simSizeSol, 0.5);
  assert.equal(scalping.scaleOut, true);
  assert.equal(conservative.scaleOut, false);
  assert.equal(scalping.allowMayhem, true);
  assert.equal(conservative.allowMayhem, false);
  assert.equal(conservative.scratchAfterSec, 0);
  assert.ok(scalping.scratchAfterSec > 0);
  assert.ok(scalping.minUpPct > 0);
  assert.ok(scalping.maxHoldSec < conservative.maxHoldSec);
  assert.ok(scalping.stopLossPct < conservative.stopLossPct);
});

test("a scalp waits for a bid that is already up, then takes it", () => {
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
    minBuyQuoteLamports: BigInt(profile.minBuyQuoteSol * 1_000_000_000),
    maxSellToBuyBps: profile.maxSellToBuyPct * 100,
    minUpBps: profile.minUpPct * 100,
    maxUpBps: profile.maxUpPct * 100,
    minConsecutiveBuys: profile.minConsecutiveBuys,
  } as Config;
  const ready: GateInput = {
    ageSec: 12,
    quoteIsSol: true,
    mayhem: true,
    complete: false,
    devSold: false,
    leadSold: false,
    sameSlotNonCreatorBuyers: 1,
    progressBps: 800,
    uniqueBuyers: 5,
    topBuyerShareBps: 2_000,
    buyQuote: 2_000_000_000n,
    sellQuote: 200_000_000n,
    upFromCreateBps: 700,
    consecutiveBuys: 3,
  };
  const reason = (row: GateInput) => {
    const decision = assessGate(row, cfg);
    return decision.action === "ready" ? "ready" : decision.reason;
  };
  assert.deepEqual(assessGate(ready, cfg), { action: "ready" });
  assert.equal(assessGate({ ...ready, devSold: true }, cfg).action, "reject");
  assert.equal(assessGate({ ...ready, leadSold: true }, cfg).action, "reject");
  assert.equal(assessGate({ ...ready, quoteIsSol: false }, cfg).action, "reject");
  assert.equal(reason({ ...ready, upFromCreateBps: 100 }), "not_running");
  assert.equal(reason({ ...ready, upFromCreateBps: 2_000 }), "extended");
  assert.equal(reason({ ...ready, consecutiveBuys: 1 }), "bid_stalled");
  assert.equal(reason({ ...ready, buyQuote: 100_000_000n }), "thin_bid");
  assert.equal(reason({ ...ready, sellQuote: 1_500_000_000n }), "sell_pressure");
});
