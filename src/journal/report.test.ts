import assert from "node:assert/strict";
import test from "node:test";
import { MIN_CLOSED_TRADES, MIN_SIM_UPTIME_MS, walletPnl } from "../config.js";
import { liveUnlock } from "../execution/live.js";
import { applySellFill, openPosition } from "../execution/paper.js";
import { replayJournal } from "./store.js";
import { buildReport } from "./report.js";
import type { Position, Reserves } from "../types.js";

const curve: Reserves = {
  virtualToken: 1_073_000_000_000_000n,
  virtualQuote: 30_000_000_000n,
  realToken: 793_100_000_000_000n,
  realQuote: 0n,
};

test("offline time between sessions is not uptime", () => {
  const lines = [
    { type: "session_start", ts: 0 },
    { type: "heartbeat", ts: 60_000 },
    { type: "session_end", ts: 60_000 },
    { type: "session_start", ts: 1_000_000 },
    { type: "heartbeat", ts: 1_060_000 },
  ];
  const replay = replayJournal(lines.map((line) => JSON.stringify(line)).join("\n"));
  assert.equal(replay.uptimeMs, 120_000);
  assert.equal(replay.sessionOpen, true);
});

test("a crashed session is closed at its last record, not at the next start", () => {
  const lines = [
    { type: "session_start", ts: 0 },
    { type: "heartbeat", ts: 60_000 },
    { type: "session_start", ts: 1_000_000 },
    { type: "heartbeat", ts: 1_030_000 },
  ];
  const replay = replayJournal(lines.map((line) => JSON.stringify(line)).join("\n"));
  assert.equal(replay.uptimeMs, 90_000);
});

test("wallet PnL is cash out minus cash in, and the live gate ignores one lucky trade", () => {
  const position = openPosition({
    mode: "conservative",
    mayhem: false,
    sameSlotBuyers: 0,
    leadSoldAtEntry: false,
    safetyChecked: true,
    mint: "Mint",
    symbol: "ALP",
    name: "Alpha",
    creator: "Creator",
    quoteMint: "So11111111111111111111111111111111111111112",
    decimals: 6,
    bondingCurve: "Curve",
    initialRealToken: curve.realToken,
    chain: curve,
    spendable: 50_000_000n,
    fee: { protocol: 95, creator: 30 },
    feeKnown: true,
    priorityFee: 100_000n,
    signalPriceSol: 0.00003,
    slot: 10,
    now: 1_000,
    uniqueBuyers: 12,
    progressBps: 2_000,
    topHolderBps: 400,
    source: "delayed_trade",
    confidence: 62,
    confidenceNotes: "base+50 mayhem+12",
    upFromCreateBps: 700,
    consecutiveBuys: 3,
    sellToBuyBps: 1_200,
    buyQuoteLamports: 1_000_000_000n,
  });
  assert.ok(position);
  assert.equal(applySellFill(position, position.tokensRemaining, "stop", 100_000n, "delayed_trade", 20, 2_000), true);
  assert.equal(position.status, "closed");
  assert.ok(walletPnl(position) < 0n);
  assert.equal(walletPnl(position), position.quoteReceived - position.quoteSpent - position.priorityFees);

  const closed: Position[] = [];
  for (let i = 0; i < MIN_CLOSED_TRADES; i += 1) {
    const pnl = i === 0 ? 100_000_000n : -1_000_000n;
    closed.push(fake(pnl, i));
  }
  const unlock = liveUnlock(MIN_SIM_UPTIME_MS + 1, closed);
  assert.equal(unlock.checks.find((check) => check.name === "expectancy")?.pass, true);
  assert.equal(unlock.checks.find((check) => check.name === "expectancy_without_best")?.pass, false);
  assert.equal(unlock.pass, false);

  const report = buildReport({
    generatedAt: 5_000,
    uptimeMs: 120_000,
    sessionOpen: false,
    positions: [position],
    skipCounts: new Map([["bundled", 3]]),
    stats: { creates: 4, trades: 10, completes: 0, unknown: 1, failed: 0, tracked: 1 },
    priorityFeeLamports: 100_000n,
  });
  assert.equal(report.closed, 1);
  assert.equal(report.losses, 1);
  assert.equal(report.realizedLamports, walletPnl(position));
  assert.equal(report.skipTotal, 3);
  assert.match(report.tokens[0].fills, /buy/);
  assert.match(report.tokens[0].fills, /stop/);
});

function fake(pnl: bigint, index: number): Position {
  const spent = 50_000_000n;
  return {
    mode: "conservative",
    mayhem: false,
    sameSlotBuyers: 0,
    leadSoldAtEntry: false,
    safetyChecked: true,
    mint: `Mint${index}`,
    symbol: "T",
    name: "T",
    creator: "C",
    quoteMint: "So11111111111111111111111111111111111111112",
    decimals: 6,
    openedAt: index,
    closedAt: index + 1,
    status: "closed",
    quoteSpent: spent,
    quoteReceived: spent + pnl,
    curveFees: 0n,
    priorityFees: 0n,
    tokensBought: 1n,
    tokensRemaining: 0n,
    entryPriceSol: 1,
    signalPriceSol: 1,
    entrySlippageBps: 0,
    mfeBps: 0,
    maeBps: 0,
    peakPriceSol: 1,
    tp1Done: false,
    tp2Done: false,
    tp3Done: false,
    defenseStage: 0,
    confidence: 50,
    confidenceNotes: "base+50",
    upFromCreateBps: 0,
    consecutiveBuys: 0,
    sellToBuyBps: 0,
    buyQuoteLamports: 0n,
    exitReasons: [],
    closeReason: "stop",
    fills: [],
    shadow: curve,
    lastChain: curve,
    uniqueBuyersAtEntry: 8,
    progressInBps: 2_000,
    progressOutBps: 2_000,
    feeProtocolBps: 95,
    feeCreatorBps: 30,
    feeKnown: true,
    topHolderBps: 100,
    bondingCurve: "Curve",
    initialRealToken: 1n,
  };
}
