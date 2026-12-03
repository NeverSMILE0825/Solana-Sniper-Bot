import { MIN_CLOSED_TRADES, MIN_SIM_UPTIME_MS, formatDuration, formatSignedSol, walletPnl } from "../config.js";
import type { Position } from "../types.js";

export interface LiveCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface LiveUnlock {
  pass: boolean;
  checks: LiveCheck[];
}

export function expectancyLamports(pnls: bigint[]): bigint {
  if (pnls.length === 0) return 0n;
  const total = pnls.reduce((sum, value) => sum + value, 0n);
  return total / BigInt(pnls.length);
}

export function expectancyWithoutBest(pnls: bigint[]): bigint | null {
  if (pnls.length < 2) return null;
  let best = pnls[0];
  let total = 0n;
  for (const value of pnls) {
    total += value;
    if (value > best) best = value;
  }
  return (total - best) / BigInt(pnls.length - 1);
}

export function liveUnlock(uptimeMs: number, closed: Position[]): LiveUnlock {
  const pnls = closed.map((position) => walletPnl(position));
  const expectancy = expectancyLamports(pnls);
  const withoutBest = expectancyWithoutBest(pnls);
  const checks: LiveCheck[] = [
    {
      name: "uptime",
      pass: uptimeMs > MIN_SIM_UPTIME_MS,
      detail: `${formatDuration(uptimeMs)} of process time counted. Need more than 7 days. Offline time does not count.`,
    },
    {
      name: "sample",
      pass: closed.length >= MIN_CLOSED_TRADES,
      detail: `${closed.length} closed trades. Need ${MIN_CLOSED_TRADES}.`,
    },
    {
      name: "expectancy",
      pass: closed.length > 0 && expectancy > 0n,
      detail: `${formatSignedSol(expectancy)} SOL average wallet PnL per closed trade.`,
    },
    {
      name: "expectancy_without_best",
      pass: withoutBest != null && withoutBest >= 0n,
      detail:
        withoutBest == null
          ? "Need at least two closed trades."
          : `${formatSignedSol(withoutBest)} SOL average after dropping the single best trade.`,
    },
  ];
  return { pass: checks.every((check) => check.pass), checks };
}

export function refuseLiveSend(): never {
  throw new Error(
    "Refusing to build or send a transaction. Simulation is the product of this build, including after the 7-day gate passes.",
  );
}
