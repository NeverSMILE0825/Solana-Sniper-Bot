import type { ExitDecision } from "./exit.js";
import type { GateDecision } from "./gates.js";

/** Paper profiles from the research spec. They are experiments, not recovered wallet settings. */
export interface LabProfile {
  id: "selective" | "scalper" | "launch_risk";
  label: string;
  orderLamports: bigint;
  maxPositions: number;
  sessionLossLamports: bigint;
  minAgeMs: number;
  maxAgeMs: number;
  ageFrom: "create" | "firstTrade";
  minBuyers: number;
  /** Zero skips the net-inflow check. */
  inflowWindowMs: number;
  maxImpactBps: number;
  maxHoldMs: number;
  stopBps: number;
  takes: { bps: number; fractionBps: number }[];
}

export const LAB_PROFILES: LabProfile[] = [
  {
    id: "selective",
    label: "Selective",
    orderLamports: 50_000_000n,
    maxPositions: 1,
    sessionLossLamports: 100_000_000n,
    minAgeMs: 3_000,
    maxAgeMs: 30_000,
    ageFrom: "create",
    minBuyers: 5,
    inflowWindowMs: 3_000,
    maxImpactBps: 100,
    maxHoldMs: 15_000,
    stopBps: 500,
    takes: [
      { bps: 800, fractionBps: 5_000 },
      { bps: 1_500, fractionBps: 5_000 },
    ],
  },
  {
    id: "scalper",
    label: "Scalper",
    orderLamports: 20_000_000n,
    maxPositions: 2,
    sessionLossLamports: 100_000_000n,
    minAgeMs: 1_000,
    maxAgeMs: 15_000,
    ageFrom: "create",
    minBuyers: 3,
    inflowWindowMs: 2_000,
    maxImpactBps: 75,
    maxHoldMs: 3_000,
    stopBps: 300,
    takes: [
      { bps: 400, fractionBps: 5_000 },
      { bps: 800, fractionBps: 5_000 },
    ],
  },
  {
    id: "launch_risk",
    label: "Launch",
    orderLamports: 10_000_000n,
    maxPositions: 1,
    sessionLossLamports: 100_000_000n,
    minAgeMs: 1_000,
    maxAgeMs: 10_000,
    ageFrom: "firstTrade",
    minBuyers: 3,
    inflowWindowMs: 0,
    maxImpactBps: 50,
    maxHoldMs: 2_000,
    stopBps: 300,
    takes: [{ bps: 600, fractionBps: 10_000 }],
  },
];

export function labProfile(id: string): LabProfile | null {
  return LAB_PROFILES.find((profile) => profile.id === id) ?? null;
}

export interface LabInput {
  ageMs: number;
  firstTradeAgeMs: number | null;
  unrelatedBuyers: number;
  netInflow: bigint;
  quoteIsSol: boolean;
  complete: boolean;
  devSold: boolean;
  impactBps: number | null;
  sellReady: boolean;
  /** Net return of buying and selling immediately, including both priority fees. */
  markBps: number | null;
}

export function decideLab(profile: LabProfile, input: LabInput): GateDecision {
  if (!input.quoteIsSol) return { action: "reject", reason: "non_sol_quote" };
  if (input.complete) return { action: "reject", reason: "graduated" };
  if (input.devSold) return { action: "reject", reason: "dev_sold" };
  const age = profile.ageFrom === "firstTrade" ? input.firstTradeAgeMs : input.ageMs;
  if (age == null) return { action: "wait", reason: "no_trade" };
  if (age < profile.minAgeMs) return { action: "wait", reason: "too_young" };
  if (age > profile.maxAgeMs) return { action: "reject", reason: "too_old" };
  if (input.unrelatedBuyers < profile.minBuyers) return { action: "wait", reason: "few_buyers" };
  if (profile.inflowWindowMs > 0 && input.netInflow <= 0n) return { action: "wait", reason: "thin_bid" };
  if (input.impactBps == null || !input.sellReady || input.markBps == null) return { action: "reject", reason: "quote_zero" };
  if (input.impactBps > profile.maxImpactBps) return { action: "reject", reason: "price_impact" };
  if (input.markBps <= -profile.stopBps) return { action: "reject", reason: "fee_floor" };
  return { action: "ready" };
}

export interface LabExitState {
  openedAt: number;
  tp1Done: boolean;
  tp2Done: boolean;
  pnlBps: number;
}

/** Stop and the hold deadline flatten the bag. Take-profit sells the configured fraction once. */
export function nextLabExit(
  state: LabExitState,
  ctx: { now: number; devSold: boolean; graduated: boolean },
  profile: LabProfile,
): ExitDecision {
  if (ctx.graduated) return { kind: "sell_all", reason: "graduated" };
  if (ctx.devSold) return { kind: "sell_all", reason: "dev_sold" };
  if (state.pnlBps <= -profile.stopBps) return { kind: "sell_all", reason: "stop" };
  if (ctx.now - state.openedAt >= profile.maxHoldMs) return { kind: "sell_all", reason: "time_stop" };
  const flags = [state.tp1Done, state.tp2Done];
  for (let index = 0; index < profile.takes.length; index += 1) {
    const take = profile.takes[index];
    if (!take || flags[index]) continue;
    if (state.pnlBps < take.bps) break;
    if (take.fractionBps >= 10_000) return { kind: "sell_all", reason: index === 0 ? "tp1" : "tp2" };
    return { kind: "sell_original_bps", bps: take.fractionBps, reason: index === 0 ? "tp1" : "tp2" };
  }
  return { kind: "hold" };
}
