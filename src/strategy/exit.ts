export interface ExitState {
  openedAt: number;
  tp1Done: boolean;
  tp2Done: boolean;
  tp3Done: boolean;
  defenseStage: number;
  peakPriceSol: number;
  pnlBps: number;
  spotPriceSol: number;
}

export interface ExitContext {
  now: number;
  devSold: boolean;
  leadSold: boolean;
  graduated: boolean;
  shock: boolean;
}

export interface ExitConfig {
  stopLossBps: number;
  tp1Bps: number;
  tp1SellBps: number;
  tp2Bps: number;
  tp2SellBps: number;
  trailBps: number;
  maxHoldSec: number;
  /** Sell when a trade is still this far red after scratchAfterSec. Zero delay disables it. */
  scratchAfterSec: number;
  scratchBelowBps: number;
  /** Clip out of a trade in pieces. Absent or false keeps a single full exit. */
  scaleOut?: boolean;
}

export type ExitDecision =
  | { kind: "hold" }
  | { kind: "sell_all"; reason: string }
  | { kind: "sell_original_bps"; bps: number; reason: string };

/** Stops and targets use wallet PnL. The trail uses spot price after a profit clip. */
export function nextExit(state: ExitState, ctx: ExitContext, cfg: ExitConfig): ExitDecision {
  if (cfg.scaleOut) return nextScaleExit(state, ctx, cfg);
  if (ctx.graduated) return { kind: "sell_all", reason: "graduated" };
  if (ctx.devSold) return { kind: "sell_all", reason: "dev_sold" };
  if (ctx.leadSold) return { kind: "sell_all", reason: "lead_buyer_sold" };
  if (ctx.shock) return { kind: "sell_all", reason: "sell_shock" };
  if (ctx.now - state.openedAt >= cfg.maxHoldSec * 1000) {
    return { kind: "sell_all", reason: "time_stop" };
  }
  if (state.pnlBps <= -cfg.stopLossBps) return { kind: "sell_all", reason: "stop" };
  if (
    cfg.scratchAfterSec > 0 &&
    !state.tp1Done &&
    ctx.now - state.openedAt >= cfg.scratchAfterSec * 1000 &&
    state.pnlBps <= -cfg.scratchBelowBps
  ) {
    return { kind: "sell_all", reason: "no_momentum" };
  }
  if (!state.tp1Done && state.pnlBps >= cfg.tp1Bps) {
    return { kind: "sell_original_bps", bps: cfg.tp1SellBps, reason: "tp1" };
  }
  if (!state.tp2Done && state.pnlBps >= cfg.tp2Bps) {
    return { kind: "sell_original_bps", bps: cfg.tp2SellBps, reason: "tp2" };
  }
  const trailLine = state.peakPriceSol * (1 - cfg.trailBps / 10_000);
  if (state.tp1Done && state.peakPriceSol > 0 && state.spotPriceSol <= trailLine) {
    return { kind: "sell_all", reason: "trail" };
  }
  return { kind: "hold" };
}

/**
 * Take profit in three clips and leave a runner. Cut a loser in halves before the hard stop,
 * and take only part of the bag on the first shock, creator sale, or lead sale.
 */
function nextScaleExit(state: ExitState, ctx: ExitContext, cfg: ExitConfig): ExitDecision {
  const stage = state.defenseStage;
  if (ctx.graduated) return { kind: "sell_all", reason: "graduated" };
  if (ctx.devSold && stage < 1) {
    if (state.pnlBps < 0) return { kind: "sell_all", reason: "dev_sold" };
    return { kind: "sell_original_bps", bps: 7_000, reason: "dev_cut" };
  }
  if (ctx.shock && stage < 1) {
    if (state.pnlBps <= -cfg.stopLossBps) return { kind: "sell_all", reason: "sell_shock" };
    return { kind: "sell_original_bps", bps: 5_000, reason: "shock_cut" };
  }
  if (ctx.leadSold && stage < 1) {
    return { kind: "sell_original_bps", bps: state.pnlBps >= 0 ? 4_000 : 6_000, reason: "lead_cut" };
  }
  if (state.pnlBps <= -cfg.stopLossBps) return { kind: "sell_all", reason: "stop" };
  const secondCut = -Math.round(cfg.stopLossBps * 0.65);
  if (stage >= 1 && stage < 2 && state.pnlBps <= secondCut) {
    return { kind: "sell_original_bps", bps: 3_000, reason: "stop_scale" };
  }
  const scratchDue =
    cfg.scratchAfterSec > 0 &&
    !state.tp1Done &&
    ctx.now - state.openedAt >= cfg.scratchAfterSec * 1000 &&
    state.pnlBps <= -cfg.scratchBelowBps;
  const earlyRed = !state.tp1Done && state.pnlBps <= -cfg.scratchBelowBps * 2;
  if (stage < 1 && (scratchDue || earlyRed)) {
    return { kind: "sell_original_bps", bps: 5_000, reason: "scratch" };
  }
  if (ctx.now - state.openedAt >= cfg.maxHoldSec * 1000) {
    return { kind: "sell_all", reason: "time_stop" };
  }
  if (!state.tp1Done && state.pnlBps >= cfg.tp1Bps) {
    return { kind: "sell_original_bps", bps: 2_000, reason: "tp1" };
  }
  if (!state.tp2Done && state.pnlBps >= cfg.tp2Bps) {
    return { kind: "sell_original_bps", bps: 3_000, reason: "tp2" };
  }
  if (!state.tp3Done && state.pnlBps >= Math.round(cfg.tp2Bps * 1.6)) {
    return { kind: "sell_original_bps", bps: 3_000, reason: "tp3" };
  }
  const trailLine = state.peakPriceSol * (1 - cfg.trailBps / 10_000);
  if (state.tp2Done && state.peakPriceSol > 0 && state.spotPriceSol <= trailLine) {
    return { kind: "sell_all", reason: "trail" };
  }
  return { kind: "hold" };
}
