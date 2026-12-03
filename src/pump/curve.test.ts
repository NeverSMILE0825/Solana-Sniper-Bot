import assert from "node:assert/strict";
import test from "node:test";
import { applyBuy, applyDelta, progressBps, quoteBuy, quoteSell, simulateRoundTrip } from "./curve.js";
import type { Reserves } from "../types.js";

const curve: Reserves = {
  virtualToken: 1_073_000_000_000_000n,
  virtualQuote: 30_000_000_000n,
  realToken: 793_100_000_000_000n,
  realQuote: 0n,
};
const fee = { protocol: 95, creator: 30 };

test("buy quote matches the published formula", () => {
  const buy = quoteBuy(curve, 50_000_000n, fee);
  assert.ok(buy);
  assert.equal(buy.net, 49_382_715n);
  assert.equal(buy.tokens, 1_763_352_433_103n);
  assert.equal(buy.curveFee, 50_000_000n - buy.net);
});

test("a round trip loses money to fees but stays inside the small-size cap", () => {
  const trip = simulateRoundTrip(curve, 50_000_000n, fee, 300, 600);
  assert.equal(trip.ok, true);
  if (!trip.ok) return;
  assert.ok(trip.sell.net < 50_000_000n);
  assert.ok(trip.lossBps < 600);
});

test("a large buy is rejected for price impact", () => {
  const trip = simulateRoundTrip(curve, 10_000_000_000n, fee, 300, 6_000);
  assert.equal(trip.ok, false);
  if (trip.ok) return;
  assert.equal(trip.reason, "price_impact");
});

test("shadow curve keeps our buy and then follows the market", () => {
  const buy = quoteBuy(curve, 50_000_000n, fee);
  assert.ok(buy);
  const shadow = applyBuy(curve, buy.net, buy.tokens);
  const later: Reserves = {
    ...curve,
    virtualQuote: curve.virtualQuote + 1_000_000_000n,
    realQuote: curve.realQuote + 1_000_000_000n,
    virtualToken: curve.virtualToken - 10_000_000n,
    realToken: curve.realToken - 10_000_000n,
  };
  const moved = applyDelta(shadow, curve, later);
  assert.equal(moved.virtualQuote, shadow.virtualQuote + 1_000_000_000n);
  assert.equal(moved.virtualToken, shadow.virtualToken - 10_000_000n);
  const back = quoteSell(moved, buy.tokens, fee);
  assert.ok(back);
  assert.ok(back.net > 0n);
});

test("progress is the fraction of real tokens sold", () => {
  assert.equal(progressBps(1_000n, 850n), 1_500);
  assert.equal(progressBps(1_000n, 1_000n), 0);
});
