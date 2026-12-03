import assert from "node:assert/strict";
import test from "node:test";
import { scoreEntry, sizeLamports, type SizeInput } from "./size.js";

const base: SizeInput = {
  mayhem: false,
  uniqueBuyers: 3,
  upFromCreateBps: 400,
  consecutiveBuys: 2,
  buyQuote: 300_000_000n,
  sellQuote: 120_000_000n,
  sameSlotBuyers: 0,
  topBuyerShareBps: 2_000,
  progressBps: 200,
};

test("a thin normal coin is sized under the 0.5 SOL anchor", () => {
  const scored = scoreEntry(base);
  assert.ok(scored.confidence < 50);
  assert.ok(sizeLamports(500_000_000n, scored.confidence) < 500_000_000n);
  assert.ok(scored.notes.includes("normal-6"));
});

test("a thick mayhem bid is sized above the anchor and capped at double", () => {
  const scored = scoreEntry({
    ...base,
    mayhem: true,
    uniqueBuyers: 9,
    upFromCreateBps: 800,
    consecutiveBuys: 5,
    buyQuote: 2_000_000_000n,
    sellQuote: 100_000_000n,
    progressBps: 800,
  });
  assert.ok(scored.confidence > 50);
  const size = sizeLamports(500_000_000n, scored.confidence);
  assert.ok(size > 500_000_000n);
  assert.ok(size <= 1_000_000_000n);
  assert.equal(sizeLamports(500_000_000n, 100), 1_000_000_000n);
  assert.equal(sizeLamports(500_000_000n, 50), 500_000_000n);
  assert.equal(sizeLamports(500_000_000n, 0), 200_000_000n);
});
