import fs from "node:fs";
import {
  csvCell,
  formatDuration,
  formatPctFromBps,
  formatSignedSol,
  formatSol,
  liquidationPnl,
  pnlBps,
  utcDay,
  walletPnl,
} from "../config.js";
import { liveUnlock, type LiveUnlock } from "../execution/live.js";
import { humanPrice, quoteSell } from "../pump/curve.js";
import type { Position, RunStats } from "../types.js";

export const METHODOLOGY = [
  "Wallet PnL is SOL leaving the wallet minus SOL returning to it. Curve fees are already inside those cashflows and are not subtracted again.",
  "Buys use the pump.fun buyExactSolIn formula: fee is taken from the spend, then the constant product runs with the documented 1 lamport buffer.",
  "Sells use the constant-product output, then the protocol fee and creator fee.",
  "Until a live trade on that coin reports a fee, the fee is 0.95% protocol plus 0.30% creator (1.25% total), the bonding-curve schedule published 30 Nov 2026. A later trade on that coin replaces the fee with the reported one.",
  "Each simulated transaction also subtracts the configured priority fee.",
  "Entry fills after the slot delay, on the curve behind the next trade, or on a polled account if no trade arrives. The fill is not the signal price.",
  "A shadow curve keeps our own price impact, then applies later changes in the real reserves. Marking uses that shadow curve.",
  "Unrealized PnL is the net SOL a sell of the remaining tokens would return now, minus the remaining cost and one more priority fee.",
  "Stops and profit targets use that wallet PnL. The trail is a spot-price trail after the first target.",
  "No transaction is sent. Tokens created before the process was watching are ignored.",
];

export interface TokenRow {
  mint: string;
  symbol: string;
  name: string;
  status: "open" | "closed";
  openedAt: string;
  closedAt: string;
  holdSec: number;
  spentSol: string;
  receivedSol: string;
  priorityFeeSol: string;
  curveFeeSol: string;
  walletPnlSol: string;
  walletPnlLamports: string;
  walletPnlBps: number;
  unrealizedSol: string;
  markSol: string;
  markLamports: string;
  markBps: number;
  entryPriceSol: number;
  exitVwapSol: number | null;
  signalPriceSol: number;
  entrySlippageBps: number;
  mfeBps: number;
  maeBps: number;
  exitReasons: string;
  closeReason: string;
  progressInPct: string;
  progressOutPct: string;
  uniqueBuyers: number;
  creator: string;
  quoteMint: string;
  feeBps: number;
  feeKnown: boolean;
  topHolderPct: string;
  fills: string;
  mode: string;
  mayhem: boolean;
  sameSlotBuyers: number;
  leadSoldAtEntry: boolean;
  safetyChecked: boolean;
  confidence: number;
  confidenceNotes: string;
  upFromCreatePct: string;
  consecutiveBuys: number;
  sellToBuyPct: string;
}

export interface ReportModel {
  generatedAt: string;
  uptimeMs: number;
  sessionOpen: boolean;
  unlock: LiveUnlock;
  closed: number;
  open: number;
  wins: number;
  losses: number;
  scratches: number;
  winRatePct: number | null;
  realizedLamports: bigint;
  unrealizedLamports: bigint;
  markLamports: bigint;
  expectancyLamports: bigint;
  expectancyWithoutBestLamports: bigint | null;
  profitFactor: number | null;
  averageWinLamports: bigint;
  averageLossLamports: bigint;
  medianLamports: bigint;
  maxDrawdownLamports: bigint;
  averageHoldSec: number;
  averageMfeBps: number;
  averageMaeBps: number;
  curveFeesLamports: bigint;
  priorityFeesLamports: bigint;
  best: { mint: string; symbol: string; pnl: bigint } | null;
  worst: { mint: string; symbol: string; pnl: bigint } | null;
  daily: { date: string; trades: number; pnl: bigint }[];
  equity: { ts: number; pnl: bigint }[];
  skips: { reason: string; count: number }[];
  skipTotal: number;
  tokens: TokenRow[];
  stats: RunStats;
}

function markOf(position: Position, extraPriority: bigint): bigint {
  if (position.status === "closed" || position.tokensRemaining <= 0n) return walletPnl(position);
  const sold = quoteSell(position.shadow, position.tokensRemaining, {
    protocol: position.feeProtocolBps,
    creator: position.feeCreatorBps,
  });
  return liquidationPnl(position, sold?.net ?? 0n, extraPriority);
}

function fillsText(position: Position): string {
  return position.fills
    .map((fill) => {
      const side = fill.side;
      const sol = formatSol(fill.quoteWallet, 6);
      return `${side} ${sol} SOL @ ${fill.priceSol.toExponential(4)} ${fill.reason} ${fill.source}`;
    })
    .join(" | ");
}

function rowFor(position: Position, now: number, extraPriority: bigint): TokenRow {
  const mark = markOf(position, extraPriority);
  const realized = walletPnl(position);
  const unrealized = position.status === "open" ? mark : 0n;
  const soldTokens = position.tokensBought - position.tokensRemaining;
  const exitVwap = soldTokens > 0n ? humanPrice(position.quoteReceived, soldTokens, position.decimals) : null;
  const end = position.closedAt ?? now;
  return {
    mint: position.mint,
    symbol: position.symbol || position.mint.slice(0, 4),
    name: position.name,
    status: position.status,
    openedAt: new Date(position.openedAt).toISOString(),
    closedAt: position.closedAt == null ? "" : new Date(position.closedAt).toISOString(),
    holdSec: Math.max(0, Math.round((end - position.openedAt) / 1000)),
    spentSol: formatSol(position.quoteSpent),
    receivedSol: formatSol(position.quoteReceived),
    priorityFeeSol: formatSol(position.priorityFees),
    curveFeeSol: formatSol(position.curveFees),
    walletPnlSol: formatSignedSol(realized),
    walletPnlLamports: realized.toString(),
    walletPnlBps: pnlBps(realized, position.quoteSpent),
    unrealizedSol: formatSignedSol(unrealized),
    markSol: formatSignedSol(mark),
    markLamports: mark.toString(),
    markBps: pnlBps(mark, position.quoteSpent),
    entryPriceSol: position.entryPriceSol,
    exitVwapSol: exitVwap,
    signalPriceSol: position.signalPriceSol,
    entrySlippageBps: position.entrySlippageBps,
    mfeBps: position.mfeBps,
    maeBps: position.maeBps,
    exitReasons: position.exitReasons.join(", "),
    closeReason: position.closeReason ?? "",
    progressInPct: (position.progressInBps / 100).toFixed(2),
    progressOutPct: ((position.progressOutBps ?? position.progressInBps) / 100).toFixed(2),
    uniqueBuyers: position.uniqueBuyersAtEntry,
    creator: position.creator,
    quoteMint: position.quoteMint,
    feeBps: position.feeProtocolBps + position.feeCreatorBps,
    feeKnown: position.feeKnown,
    topHolderPct: (position.topHolderBps / 100).toFixed(2),
    fills: fillsText(position),
    mode: position.mode || "conservative",
    mayhem: position.mayhem,
    sameSlotBuyers: position.sameSlotBuyers,
    leadSoldAtEntry: position.leadSoldAtEntry,
    safetyChecked: position.safetyChecked,
    confidence: position.confidence,
    confidenceNotes: position.confidenceNotes,
    upFromCreatePct: (position.upFromCreateBps / 100).toFixed(2),
    consecutiveBuys: position.consecutiveBuys,
    sellToBuyPct: (position.sellToBuyBps / 100).toFixed(2),
  };
}

export function buildReport(args: {
  generatedAt: number;
  uptimeMs: number;
  sessionOpen: boolean;
  positions: Position[];
  skipCounts: Map<string, number>;
  stats: RunStats;
  priorityFeeLamports: bigint;
}): ReportModel {
  const closedPositions = args.positions
    .filter((position) => position.status === "closed")
    .sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
  const openPositions = args.positions.filter((position) => position.status === "open");
  const closedPnls = closedPositions.map((position) => walletPnl(position));
  const realized = closedPnls.reduce((sum, value) => sum + value, 0n);
  let unrealized = 0n;
  for (const position of openPositions) unrealized += markOf(position, args.priorityFeeLamports);
  const wins = closedPnls.filter((value) => value > 0n);
  const losses = closedPnls.filter((value) => value < 0n);
  const scratches = closedPnls.length - wins.length - losses.length;
  const grossWin = wins.reduce((sum, value) => sum + value, 0n);
  const grossLoss = losses.reduce((sum, value) => sum + value, 0n);
  const sorted = [...closedPnls].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const median = sorted.length === 0 ? 0n : sorted[Math.floor((sorted.length - 1) / 2)];
  let peak = 0n;
  let equity = 0n;
  let maxDrawdown = 0n;
  const equityCurve: { ts: number; pnl: bigint }[] = [];
  for (const position of closedPositions) {
    equity += walletPnl(position);
    equityCurve.push({ ts: position.closedAt ?? position.openedAt, pnl: equity });
    if (equity > peak) peak = equity;
    const drawdown = peak - equity;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;
  }
  const dailyMap = new Map<string, { trades: number; pnl: bigint }>();
  for (const position of closedPositions) {
    const day = utcDay(position.closedAt ?? position.openedAt);
    const bucket = dailyMap.get(day) ?? { trades: 0, pnl: 0n };
    bucket.trades += 1;
    bucket.pnl += walletPnl(position);
    dailyMap.set(day, bucket);
  }
  let best: ReportModel["best"] = null;
  let worst: ReportModel["worst"] = null;
  for (const position of closedPositions) {
    const pnl = walletPnl(position);
    if (!best || pnl > best.pnl) best = { mint: position.mint, symbol: position.symbol, pnl };
    if (!worst || pnl < worst.pnl) worst = { mint: position.mint, symbol: position.symbol, pnl };
  }
  const hold = closedPositions.reduce((sum, position) => sum + ((position.closedAt ?? position.openedAt) - position.openedAt) / 1000, 0);
  const mfe = closedPositions.reduce((sum, position) => sum + position.mfeBps, 0);
  const mae = closedPositions.reduce((sum, position) => sum + position.maeBps, 0);
  const curveFees = args.positions.reduce((sum, position) => sum + position.curveFees, 0n);
  const priorityFees = args.positions.reduce((sum, position) => sum + position.priorityFees, 0n);
  const withoutBest = (() => {
    if (closedPnls.length < 2) return null;
    let top = closedPnls[0];
    for (const value of closedPnls) if (value > top) top = value;
    return (realized - top) / BigInt(closedPnls.length - 1);
  })();
  const tokens = [...openPositions, ...closedPositions.slice().reverse()].map((position) =>
    rowFor(position, args.generatedAt, args.priorityFeeLamports),
  );
  const skips = [...args.skipCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);
  return {
    generatedAt: new Date(args.generatedAt).toISOString(),
    uptimeMs: args.uptimeMs,
    sessionOpen: args.sessionOpen,
    unlock: liveUnlock(args.uptimeMs, closedPositions),
    closed: closedPositions.length,
    open: openPositions.length,
    wins: wins.length,
    losses: losses.length,
    scratches,
    winRatePct: closedPositions.length === 0 ? null : (wins.length / closedPositions.length) * 100,
    realizedLamports: realized,
    unrealizedLamports: unrealized,
    markLamports: realized + unrealized,
    expectancyLamports: closedPositions.length === 0 ? 0n : realized / BigInt(closedPositions.length),
    expectancyWithoutBestLamports: withoutBest,
    profitFactor: grossLoss === 0n ? null : Number(grossWin) / Number(-grossLoss),
    averageWinLamports: wins.length === 0 ? 0n : grossWin / BigInt(wins.length),
    averageLossLamports: losses.length === 0 ? 0n : grossLoss / BigInt(losses.length),
    medianLamports: median,
    maxDrawdownLamports: maxDrawdown,
    averageHoldSec: closedPositions.length === 0 ? 0 : hold / closedPositions.length,
    averageMfeBps: closedPositions.length === 0 ? 0 : mfe / closedPositions.length,
    averageMaeBps: closedPositions.length === 0 ? 0 : mae / closedPositions.length,
    curveFeesLamports: curveFees,
    priorityFeesLamports: priorityFees,
    best,
    worst,
    daily: [...dailyMap.entries()].map(([date, bucket]) => ({ date, ...bucket })),
    equity: equityCurve,
    skips,
    skipTotal: skips.reduce((sum, row) => sum + row.count, 0),
    tokens,
    stats: args.stats,
  };
}

function checkMark(pass: boolean): string {
  return pass ? "PASS" : "FAIL";
}

function tokenBlock(row: TokenRow): string {
  return [
    `${row.status.toUpperCase()}  ${row.symbol}  ${row.name}  ${row.markSol} SOL (${formatPctFromBps(row.markBps)})`,
    `  mint: ${row.mint}`,
    `  creator: ${row.creator}`,
    `  opened: ${row.openedAt}   closed: ${row.closedAt || "-"}   hold: ${formatDuration(row.holdSec * 1000)}`,
    `  spent: ${row.spentSol} SOL   received: ${row.receivedSol} SOL`,
    `  curve fees (inside the prices): ${row.curveFeeSol} SOL   priority fees: ${row.priorityFeeSol} SOL`,
    `  fee used: ${(row.feeBps / 100).toFixed(2)}% (${row.feeKnown ? "seen on chain" : "documented default"})`,
    `  SOL out minus SOL in, fees included: ${row.walletPnlSol} SOL (${formatPctFromBps(row.walletPnlBps)})`,
    `  open-position PnL: ${row.unrealizedSol} SOL`,
    `  PnL if flat now: ${row.markSol} SOL (${formatPctFromBps(row.markBps)})`,
    `  entry price: ${row.entryPriceSol.toExponential(4)} SOL   signal: ${row.signalPriceSol.toExponential(4)}   slippage: ${formatPctFromBps(row.entrySlippageBps)}`,
    `  exit VWAP: ${row.exitVwapSol == null ? "-" : row.exitVwapSol.toExponential(4)} SOL`,
    `  MFE: ${formatPctFromBps(row.mfeBps)}   MAE: ${formatPctFromBps(row.maeBps)}`,
    `  mode: ${row.mode}   mayhem: ${row.mayhem ? "yes" : "no"}   confidence: ${row.confidence}   ${row.confidenceNotes || "-"}`,
    `  up from create: ${row.upFromCreatePct}%   buy streak: ${row.consecutiveBuys}   sells/buys: ${row.sellToBuyPct}%`,
    `  same-slot buyers: ${row.sameSlotBuyers}   lead sold before entry: ${row.leadSoldAtEntry ? "yes" : "no"}   account check: ${row.safetyChecked ? "yes" : "skipped"}`,
    `  progress: ${row.progressInPct}% -> ${row.progressOutPct}%   unique buyers: ${row.uniqueBuyers}   top holder: ${row.topHolderPct}%`,
    `  exits: ${row.exitReasons || "-"}   close: ${row.closeReason || "-"}`,
    `  fills: ${row.fills}`,
  ].join("\n");
}

export function formatReport(report: ReportModel): string {
  const lines: string[] = [];
  lines.push("Solana sniper simulation report");
  lines.push(`Generated: ${report.generatedAt}`);
  lines.push("Mode: simulation. No transaction is sent.");
  lines.push("");
  lines.push("Methodology");
  for (const line of METHODOLOGY) lines.push(`- ${line}`);
  lines.push("");
  lines.push("Live unlock (this build still will not send)");
  for (const check of report.unlock.checks) {
    lines.push(`- [${checkMark(check.pass)}] ${check.name}: ${check.detail}`);
  }
  lines.push(`- verdict: ${report.unlock.pass ? "journal passed the statistical gate" : "locked"}`);
  if (report.sessionOpen) {
    lines.push("Uptime stops at the last journal record. A running process is at most one heartbeat ahead. Time while the process is stopped is not counted.");
  }
  lines.push("");
  lines.push("Summary");
  lines.push(`- uptime: ${formatDuration(report.uptimeMs)}`);
  lines.push(`- closed: ${report.closed}   open: ${report.open}   wins: ${report.wins}   losses: ${report.losses}   flat: ${report.scratches}`);
  lines.push(`- win rate: ${report.winRatePct == null ? "-" : `${report.winRatePct.toFixed(2)}%`}`);
  lines.push(`- realized wallet PnL: ${formatSignedSol(report.realizedLamports)} SOL`);
  lines.push(`- unrealized: ${formatSignedSol(report.unrealizedLamports)} SOL`);
  lines.push(`- mark (realized + unrealized): ${formatSignedSol(report.markLamports)} SOL`);
  lines.push(`- expectancy: ${formatSignedSol(report.expectancyLamports)} SOL per closed trade`);
  lines.push(
    `- expectancy without best trade: ${report.expectancyWithoutBestLamports == null ? "-" : `${formatSignedSol(report.expectancyWithoutBestLamports)} SOL`}`,
  );
  lines.push(`- profit factor: ${report.profitFactor == null ? "-" : report.profitFactor.toFixed(3)}`);
  lines.push(`- average win: ${formatSignedSol(report.averageWinLamports)} SOL   average loss: ${formatSignedSol(report.averageLossLamports)} SOL`);
  lines.push(`- median closed PnL: ${formatSignedSol(report.medianLamports)} SOL`);
  lines.push(`- max drawdown: ${formatSol(report.maxDrawdownLamports)} SOL`);
  lines.push(`- average hold: ${formatDuration(report.averageHoldSec * 1000)}`);
  lines.push(`- average MFE: ${formatPctFromBps(Math.round(report.averageMfeBps))}   average MAE: ${formatPctFromBps(Math.round(report.averageMaeBps))}`);
  lines.push(`- curve fees: ${formatSol(report.curveFeesLamports)} SOL   priority fees: ${formatSol(report.priorityFeesLamports)} SOL`);
  if (report.best) lines.push(`- best: ${report.best.symbol} ${report.best.mint} ${formatSignedSol(report.best.pnl)} SOL`);
  if (report.worst) lines.push(`- worst: ${report.worst.symbol} ${report.worst.mint} ${formatSignedSol(report.worst.pnl)} SOL`);
  lines.push(
    `- chain events this process remembered: creates ${report.stats.creates}, trades ${report.stats.trades}, completes ${report.stats.completes}, unknown ${report.stats.unknown}, decode failures ${report.stats.failed}`,
  );
  lines.push("");
  lines.push("Daily realized PnL (UTC, closed trades)");
  if (report.daily.length === 0) lines.push("- none yet");
  for (const day of report.daily) {
    lines.push(`- ${day.date}  ${day.trades} trades  ${formatSignedSol(day.pnl)} SOL`);
  }
  lines.push("");
  lines.push("Skip reasons");
  lines.push(`- total skipped tokens: ${report.skipTotal}`);
  if (report.skips.length === 0) lines.push("- none yet");
  for (const skip of report.skips) lines.push(`- ${skip.reason}: ${skip.count}`);
  lines.push("");
  lines.push("Per token");
  if (report.tokens.length === 0) lines.push("- no simulated trades yet");
  for (const token of report.tokens) {
    lines.push(tokenBlock(token));
    lines.push("");
  }
  return lines.join("\n");
}

const CSV_HEADER = [
  "mint",
  "symbol",
  "name",
  "status",
  "opened_at",
  "closed_at",
  "hold_sec",
  "spent_sol",
  "received_sol",
  "priority_fee_sol",
  "curve_fee_sol",
  "wallet_pnl_sol",
  "wallet_pnl_pct",
  "unrealized_sol",
  "mark_sol",
  "mark_pct",
  "entry_price_sol",
  "exit_vwap_sol",
  "signal_price_sol",
  "entry_slippage_pct",
  "mfe_pct",
  "mae_pct",
  "exit_reasons",
  "close_reason",
  "progress_in_pct",
  "progress_out_pct",
  "unique_buyers",
  "top_holder_pct",
  "fee_pct",
  "fee_known",
  "creator",
  "quote_mint",
  "fills",
  "mode",
  "mayhem",
  "same_slot_buyers",
  "lead_sold_at_entry",
  "safety_checked",
  "confidence",
  "confidence_notes",
  "up_from_create_pct",
  "consecutive_buys",
  "sell_to_buy_pct",
];

export function formatCsv(report: ReportModel): string {
  const lines = [CSV_HEADER.join(",")];
  for (const row of report.tokens) {
    lines.push(
      [
        row.mint,
        row.symbol,
        row.name,
        row.status,
        row.openedAt,
        row.closedAt,
        row.holdSec,
        row.spentSol,
        row.receivedSol,
        row.priorityFeeSol,
        row.curveFeeSol,
        row.walletPnlSol,
        (row.walletPnlBps / 100).toFixed(2),
        row.unrealizedSol,
        row.markSol,
        (row.markBps / 100).toFixed(2),
        row.entryPriceSol,
        row.exitVwapSol ?? "",
        row.signalPriceSol,
        (row.entrySlippageBps / 100).toFixed(2),
        (row.mfeBps / 100).toFixed(2),
        (row.maeBps / 100).toFixed(2),
        row.exitReasons,
        row.closeReason,
        row.progressInPct,
        row.progressOutPct,
        row.uniqueBuyers,
        row.topHolderPct,
        (row.feeBps / 100).toFixed(2),
        row.feeKnown,
        row.creator,
        row.quoteMint,
        row.fills,
        row.mode,
        row.mayhem,
        row.sameSlotBuyers,
        row.leadSoldAtEntry,
        row.safetyChecked,
        row.confidence,
        row.confidenceNotes,
        row.upFromCreatePct,
        row.consecutiveBuys,
        row.sellToBuyPct,
      ]
        .map((value) => csvCell(value))
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function reportJson(report: ReportModel): string {
  return `${JSON.stringify(report, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`;
}

export function writeReport(paths: { reportJson: string; reportTxt: string; tradesCsv: string }, report: ReportModel): void {
  fs.writeFileSync(paths.reportTxt, formatReport(report));
  fs.writeFileSync(paths.reportJson, reportJson(report));
  fs.writeFileSync(paths.tradesCsv, formatCsv(report));
}
