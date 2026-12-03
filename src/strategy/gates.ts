import type { Config } from "../config.js";

export interface GateInput {
  ageSec: number;
  quoteIsSol: boolean;
  mayhem: boolean;
  complete: boolean;
  devSold: boolean;
  leadSold: boolean;
  sameSlotNonCreatorBuyers: number;
  progressBps: number;
  uniqueBuyers: number;
  topBuyerShareBps: number;
  /** Quote lamports bought and sold since create. Omitted values skip the flow checks. */
  buyQuote?: bigint;
  sellQuote?: bigint;
  /** Gain from the create price, in basis points. */
  upFromCreateBps?: number;
  consecutiveBuys?: number;
}

export type GateDecision =
  | { action: "ready" }
  | { action: "wait"; reason: string }
  | { action: "reject"; reason: string };

export function assessGate(input: GateInput, cfg: Config): GateDecision {
  if (!input.quoteIsSol) return { action: "reject", reason: "non_sol_quote" };
  if (input.mayhem && cfg.allowMayhem !== true) return { action: "reject", reason: "mayhem" };
  if (input.complete) return { action: "reject", reason: "graduated" };
  if (input.devSold) return { action: "reject", reason: "dev_sold" };
  if (input.sameSlotNonCreatorBuyers >= cfg.bundleNonCreatorBuyers) {
    return { action: "reject", reason: "bundled" };
  }
  if (input.progressBps > cfg.maxProgressBps) {
    return { action: "reject", reason: "progress_too_high" };
  }

  const flow = flowReason(input, cfg);
  let waiting: string | null = null;
  if (input.ageSec < cfg.minAgeSec) waiting = "too_young";
  else if (input.progressBps < cfg.minProgressBps) waiting = "progress_too_low";
  else if (input.uniqueBuyers < cfg.minUniqueBuyers) waiting = "few_buyers";
  else if (input.topBuyerShareBps > cfg.maxTopBuyerBps) waiting = "buyer_concentration";
  else if (flow) waiting = flow;

  if (waiting) {
    if (input.ageSec >= cfg.maxWatchSec) return { action: "reject", reason: waiting };
    return { action: "wait", reason: waiting };
  }
  if (input.leadSold && cfg.allowLeadSold !== true) return { action: "reject", reason: "lead_buyer_sold" };
  if (input.ageSec >= cfg.maxWatchSec) return { action: "reject", reason: "watch_expired" };
  return { action: "ready" };
}

function flowReason(input: GateInput, cfg: Config): string | null {
  const minBuy = cfg.minBuyQuoteLamports ?? 0n;
  const buy = input.buyQuote ?? 0n;
  const sell = input.sellQuote ?? 0n;
  if (minBuy > 0n && buy < minBuy) return "thin_bid";
  const maxSell = cfg.maxSellToBuyBps ?? 10_000;
  if (maxSell < 10_000 && buy > 0n && (sell * 10_000n) / buy > BigInt(maxSell)) return "sell_pressure";
  const minUp = cfg.minUpBps ?? 0;
  const maxUp = cfg.maxUpBps ?? 100_000;
  const up = input.upFromCreateBps ?? 0;
  if (minUp > 0 && up < minUp) return "not_running";
  if (maxUp < 100_000 && up > maxUp) return "extended";
  const minStreak = cfg.minConsecutiveBuys ?? 0;
  if (minStreak > 1 && (input.consecutiveBuys ?? 0) < minStreak) return "bid_stalled";
  return null;
}

export function topBuyerShareBps(volumes: Iterable<bigint>, uncounted: bigint): number {
  let max = 0n;
  let sum = uncounted;
  for (const volume of volumes) {
    sum += volume;
    if (volume > max) max = volume;
  }
  if (sum <= 0n) return 0;
  return Number((max * 10_000n) / sum);
}
