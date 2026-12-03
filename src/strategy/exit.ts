export interface ExitState {
  openedAt: number;
  tp1Done: boolean;
  tp2Done: boolean;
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
}

export type ExitDecision =
  | { kind: "hold" }
  | { kind: "sell_all"; reason: string }
  | { kind: "sell_original_bps"; bps: number; reason: string };

/** Stops and targets use wallet PnL. The trail uses spot price after the first target. */
export function nextExit(state: ExitState, ctx: ExitContext, cfg: ExitConfig): ExitDecision {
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
