import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { modeProfile, parseMode, type BotMode } from "./strategy/modes.js";
import type { Position, Reserves } from "./types.js";

dotenv.config({ quiet: true });

export interface Paths {
  data: string;
  journal: string;
  reportJson: string;
  reportTxt: string;
  tradesCsv: string;
  log: string;
  kill: string;
}

export interface Config {
  mode: BotMode;
  allowMayhem: boolean;
  allowLeadSold: boolean;
  rpcUrl: string;
  wsUrl?: string;
  liveFlag: boolean;
  simSizeLamports: bigint;
  dailyLossLamports: bigint;
  priorityFeeLamports: bigint;
  maxPositions: number;
  minAgeSec: number;
  maxWatchSec: number;
  minProgressBps: number;
  maxProgressBps: number;
  graduationExitBps: number;
  minUniqueBuyers: number;
  maxTopBuyerBps: number;
  maxTopHolderBps: number;
  bundleNonCreatorBuyers: number;
  maxPriceImpactBps: number;
  maxRoundTripLossBps: number;
  fillDelaySlots: number;
  fillTimeoutMs: number;
  stopLossBps: number;
  tp1Bps: number;
  tp1SellBps: number;
  tp2Bps: number;
  tp2SellBps: number;
  trailBps: number;
  maxHoldSec: number;
  emergencySellBps: number;
  minBuyQuoteLamports: bigint;
  maxSellToBuyBps: number;
  minUpBps: number;
  maxUpBps: number;
  minConsecutiveBuys: number;
  maxChaseBps: number;
  scratchAfterSec: number;
  scratchBelowBps: number;
  scaleOut: boolean;
  defaultProtocolFeeBps: number;
  defaultCreatorFeeBps: number;
  logSilenceMs: number;
  paths: Paths;
}

/** The live gate is fixed. A shorter trial cannot unlock it. */
export const MIN_SIM_UPTIME_MS = 7 * 24 * 60 * 60 * 1000;
export const MIN_CLOSED_TRADES = 30;

export function dataPaths(root = process.cwd()): Paths {
  const data = path.join(root, "data");
  return {
    data,
    journal: path.join(data, "journal.jsonl"),
    reportJson: path.join(data, "report.json"),
    reportTxt: path.join(data, "report.txt"),
    tradesCsv: path.join(data, "trades.csv"),
    log: path.join(data, "bot.log"),
    kill: path.join(data, "KILL"),
  };
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number`);
  }
  return value;
}

function solLamports(name: string, fallbackSol: number): bigint {
  return BigInt(Math.round(num(name, fallbackSol) * 1_000_000_000));
}

function pctBps(name: string, fallbackPct: number): number {
  return Math.round(num(name, fallbackPct) * 100);
}

export function loadConfig(options: { requireRpc: boolean }): Config {
  const rpcUrl = process.env.RPC_URL?.trim() ?? "";
  if (options.requireRpc && rpcUrl === "") {
    throw new Error(
      "RPC_URL is missing. Copy .env.example to .env and set a websocket-capable Solana RPC.",
    );
  }
  const ws = process.env.WS_URL?.trim();
  const paths = dataPaths();
  const mode = parseMode(process.env.MODE);
  const profile = modeProfile(mode);
  return {
    mode,
    allowMayhem: profile.allowMayhem,
    allowLeadSold: profile.allowLeadSold,
    rpcUrl,
    wsUrl: ws ? ws : undefined,
    liveFlag: (process.env.LIVE ?? "false").toLowerCase() === "true",
    simSizeLamports: solLamports("SIM_SIZE_SOL", profile.simSizeSol),
    dailyLossLamports: solLamports("DAILY_LOSS_SOL", profile.dailyLossSol),
    priorityFeeLamports: solLamports("PRIORITY_FEE_SOL", 0.0001),
    maxPositions: Math.max(1, Math.round(num("MAX_POSITIONS", profile.maxPositions))),
    minAgeSec: num("MIN_AGE_SEC", profile.minAgeSec),
    maxWatchSec: num("MAX_WATCH_SEC", profile.maxWatchSec),
    minProgressBps: pctBps("MIN_PROGRESS_PCT", profile.minProgressPct),
    maxProgressBps: pctBps("MAX_PROGRESS_PCT", profile.maxProgressPct),
    graduationExitBps: pctBps("GRADUATION_EXIT_PCT", profile.graduationExitPct),
    minUniqueBuyers: Math.round(num("MIN_UNIQUE_BUYERS", profile.minUniqueBuyers)),
    maxTopBuyerBps: pctBps("MAX_TOP_BUYER_PCT", profile.maxTopBuyerPct),
    maxTopHolderBps: pctBps("MAX_TOP_HOLDER_PCT", profile.maxTopHolderPct),
    bundleNonCreatorBuyers: Math.max(1, Math.round(num("BUNDLE_NON_CREATOR_BUYERS", profile.bundleNonCreatorBuyers))),
    maxPriceImpactBps: pctBps("MAX_PRICE_IMPACT_PCT", profile.maxPriceImpactPct),
    maxRoundTripLossBps: pctBps("MAX_ROUND_TRIP_LOSS_PCT", profile.maxRoundTripLossPct),
    fillDelaySlots: Math.max(1, Math.round(num("FILL_DELAY_SLOTS", profile.fillDelaySlots))),
    fillTimeoutMs: Math.max(500, Math.round(num("FILL_TIMEOUT_MS", profile.fillTimeoutMs))),
    stopLossBps: pctBps("STOP_LOSS_PCT", profile.stopLossPct),
    tp1Bps: pctBps("TP1_PCT", profile.tp1Pct),
    tp1SellBps: pctBps("TP1_SELL_PCT", profile.tp1SellPct),
    tp2Bps: pctBps("TP2_PCT", profile.tp2Pct),
    tp2SellBps: pctBps("TP2_SELL_PCT", profile.tp2SellPct),
    trailBps: pctBps("TRAIL_PCT", profile.trailPct),
    maxHoldSec: num("MAX_HOLD_SEC", profile.maxHoldSec),
    emergencySellBps: pctBps("EMERGENCY_SELL_PCT", profile.emergencySellPct),
    minBuyQuoteLamports: solLamports("MIN_BUY_QUOTE_SOL", profile.minBuyQuoteSol),
    maxSellToBuyBps: pctBps("MAX_SELL_TO_BUY_PCT", profile.maxSellToBuyPct),
    minUpBps: pctBps("MIN_UP_PCT", profile.minUpPct),
    maxUpBps: pctBps("MAX_UP_PCT", profile.maxUpPct),
    minConsecutiveBuys: Math.round(num("MIN_CONSECUTIVE_BUYS", profile.minConsecutiveBuys)),
    maxChaseBps: pctBps("MAX_CHASE_PCT", profile.maxChasePct),
    scratchAfterSec: num("SCRATCH_AFTER_SEC", profile.scratchAfterSec),
    scratchBelowBps: pctBps("SCRATCH_BELOW_PCT", profile.scratchBelowPct),
    scaleOut: profile.scaleOut,
    defaultProtocolFeeBps: Math.round(num("PROTOCOL_FEE_BPS", 95)),
    defaultCreatorFeeBps: Math.round(num("CREATOR_FEE_BPS", 30)),
    logSilenceMs: Math.round(num("LOG_SILENCE_MS", 60_000)),
    paths,
  };
}

export function ensureDataDir(paths: Paths): void {
  fs.mkdirSync(paths.data, { recursive: true });
}

export function cloneReserves(reserves: Reserves): Reserves {
  return { ...reserves };
}

export function walletPnl(position: Pick<Position, "quoteSpent" | "quoteReceived" | "priorityFees">): bigint {
  return position.quoteReceived - position.quoteSpent - position.priorityFees;
}

export function liquidationPnl(
  position: Pick<Position, "quoteSpent" | "quoteReceived" | "priorityFees">,
  netOut: bigint,
  extraPriority: bigint,
): bigint {
  return position.quoteReceived + netOut - position.quoteSpent - position.priorityFees - extraPriority;
}

export function pnlBps(profit: bigint, cost: bigint): number {
  if (cost <= 0n) return 0;
  return Number((profit * 10_000n) / cost);
}

export function formatSol(lamports: bigint, digits = 6): string {
  const negative = lamports < 0n;
  const abs = negative ? -lamports : lamports;
  const whole = abs / 1_000_000_000n;
  const frac = (abs % 1_000_000_000n).toString().padStart(9, "0").slice(0, digits);
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

export function formatSignedSol(lamports: bigint, digits = 6): string {
  const text = formatSol(lamports, digits);
  return lamports > 0n ? `+${text}` : text;
}

export function formatPctFromBps(bps: number): string {
  const sign = bps > 0 ? "+" : "";
  return `${sign}${(bps / 100).toFixed(2)}%`;
}

export function formatDuration(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const seconds = safe % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function csvCell(value: string | number | boolean): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}
