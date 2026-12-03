export type BotMode = "conservative" | "scalping";

/** Numbers the mode owns. An env var with the same meaning replaces one of them. */
export interface ModeProfile {
  simSizeSol: number;
  dailyLossSol: number;
  maxPositions: number;
  minAgeSec: number;
  maxWatchSec: number;
  minProgressPct: number;
  maxProgressPct: number;
  graduationExitPct: number;
  minUniqueBuyers: number;
  maxTopBuyerPct: number;
  maxTopHolderPct: number;
  bundleNonCreatorBuyers: number;
  maxPriceImpactPct: number;
  maxRoundTripLossPct: number;
  fillDelaySlots: number;
  fillTimeoutMs: number;
  stopLossPct: number;
  tp1Pct: number;
  tp1SellPct: number;
  tp2Pct: number;
  tp2SellPct: number;
  trailPct: number;
  maxHoldSec: number;
  emergencySellPct: number;
  allowMayhem: boolean;
  allowLeadSold: boolean;
  /** SOL of buy prints required before an entry. Zero disables the check. */
  minBuyQuoteSol: number;
  /** Sells may be at most this percent of buys. 100 disables the check. */
  maxSellToBuyPct: number;
  /** Entry only after the curve is up at least this much from the create price. Zero disables it. */
  minUpPct: number;
  /** Skip while the curve is already up more than this from the create price. */
  maxUpPct: number;
  /** Back-to-back buy prints required. One or zero disables the check. */
  minConsecutiveBuys: number;
  /** Give back a pending fill when the market runs more than this above the signal. 100 disables it. */
  maxChasePct: number;
  /** Sell a trade that is still red after this many seconds. Zero disables it. */
  scratchAfterSec: number;
  /** Scratch when wallet PnL is at or below this loss. */
  scratchBelowPct: number;
  /** Sell in clips instead of flattening the whole position on the first signal. */
  scaleOut: boolean;
}

const CONSERVATIVE: ModeProfile = {
  simSizeSol: 0.05,
  dailyLossSol: 0.1,
  maxPositions: 2,
  minAgeSec: 60,
  maxWatchSec: 1_200,
  minProgressPct: 15,
  maxProgressPct: 70,
  graduationExitPct: 85,
  minUniqueBuyers: 8,
  maxTopBuyerPct: 40,
  maxTopHolderPct: 10,
  bundleNonCreatorBuyers: 2,
  maxPriceImpactPct: 3,
  maxRoundTripLossPct: 6,
  fillDelaySlots: 2,
  fillTimeoutMs: 3_000,
  stopLossPct: 15,
  tp1Pct: 25,
  tp1SellPct: 50,
  tp2Pct: 50,
  tp2SellPct: 30,
  trailPct: 10,
  maxHoldSec: 900,
  emergencySellPct: 20,
  allowMayhem: false,
  allowLeadSold: false,
  minBuyQuoteSol: 0,
  maxSellToBuyPct: 100,
  minUpPct: 0,
  maxUpPct: 1_000,
  minConsecutiveBuys: 0,
  maxChasePct: 100,
  scratchAfterSec: 0,
  scratchBelowPct: 0,
  scaleOut: false,
};

/**
 * Momentum paper trades. The anchor size is 0.5 SOL and each fill is scaled
 * around that by the bid. Sells clip out instead of flattening the whole bag.
 */
const SCALPING: ModeProfile = {
  simSizeSol: 0.5,
  dailyLossSol: 2.5,
  maxPositions: 6,
  minAgeSec: 6,
  maxWatchSec: 90,
  minProgressPct: 0,
  maxProgressPct: 35,
  graduationExitPct: 55,
  minUniqueBuyers: 3,
  maxTopBuyerPct: 55,
  maxTopHolderPct: 20,
  bundleNonCreatorBuyers: 3,
  maxPriceImpactPct: 5,
  maxRoundTripLossPct: 8,
  fillDelaySlots: 2,
  fillTimeoutMs: 2_500,
  stopLossPct: 6,
  tp1Pct: 6,
  tp1SellPct: 20,
  tp2Pct: 12,
  tp2SellPct: 30,
  trailPct: 8,
  maxHoldSec: 75,
  emergencySellPct: 30,
  allowMayhem: true,
  allowLeadSold: false,
  minBuyQuoteSol: 0.25,
  maxSellToBuyPct: 50,
  minUpPct: 3,
  maxUpPct: 18,
  minConsecutiveBuys: 2,
  maxChasePct: 1.5,
  scratchAfterSec: 8,
  scratchBelowPct: 1.5,
  scaleOut: true,
};

export function parseMode(raw: string | undefined): BotMode {
  const value = (raw ?? "conservative").trim().toLowerCase();
  if (value === "scalping" || value === "scalp") return "scalping";
  if (value === "conservative" || value === "safe" || value === "") return "conservative";
  throw new Error(`MODE must be conservative or scalping, got ${raw}`);
}

export function modeProfile(mode: BotMode): ModeProfile {
  return mode === "scalping" ? SCALPING : CONSERVATIVE;
}
