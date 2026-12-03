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

  let waiting: string | null = null;
  if (input.ageSec < cfg.minAgeSec) waiting = "too_young";
  else if (input.progressBps < cfg.minProgressBps) waiting = "progress_too_low";
  else if (input.uniqueBuyers < cfg.minUniqueBuyers) waiting = "few_buyers";
  else if (input.topBuyerShareBps > cfg.maxTopBuyerBps) waiting = "buyer_concentration";

  if (waiting) {
    if (input.ageSec >= cfg.maxWatchSec) return { action: "reject", reason: waiting };
    return { action: "wait", reason: waiting };
  }
  if (input.leadSold && cfg.allowLeadSold !== true) return { action: "reject", reason: "lead_buyer_sold" };
  if (input.ageSec >= cfg.maxWatchSec) return { action: "reject", reason: "watch_expired" };
  return { action: "ready" };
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
