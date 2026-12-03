export function entryAllowed(args: {
  openPositions: number;
  pendingEntries: number;
  maxPositions: number;
  dailyMarkLamports: bigint;
  dailyLossLamports: bigint;
}): { ok: true } | { ok: false; reason: "risk_max_positions" | "risk_daily_loss" } {
  if (args.openPositions + args.pendingEntries >= args.maxPositions) {
    return { ok: false, reason: "risk_max_positions" };
  }
  if (args.dailyMarkLamports <= -args.dailyLossLamports) {
    return { ok: false, reason: "risk_daily_loss" };
  }
  return { ok: true };
}
