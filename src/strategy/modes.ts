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
};

/** Many small, short paper trades so the journal can be compared later. */
const SCALPING: ModeProfile = {
  simSizeSol: 0.01,
  dailyLossSol: 2,
  maxPositions: 25,
  minAgeSec: 5,
  maxWatchSec: 90,
  minProgressPct: 0,
  maxProgressPct: 80,
  graduationExitPct: 80,
  minUniqueBuyers: 1,
  maxTopBuyerPct: 100,
  maxTopHolderPct: 35,
  bundleNonCreatorBuyers: 8,
  maxPriceImpactPct: 12,
  maxRoundTripLossPct: 15,
  fillDelaySlots: 2,
  fillTimeoutMs: 2_500,
  stopLossPct: 8,
  tp1Pct: 8,
  tp1SellPct: 60,
  tp2Pct: 15,
  tp2SellPct: 40,
  trailPct: 5,
  maxHoldSec: 90,
  emergencySellPct: 15,
  allowMayhem: true,
  allowLeadSold: true,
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
