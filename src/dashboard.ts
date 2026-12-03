import fs from "node:fs";
import http from "node:http";
import { MIN_CLOSED_TRADES, MIN_SIM_UPTIME_MS, dataPaths, ensureDataDir, formatSol, liquidationPnl, loadConfig, utcDay, walletPnl, type Config } from "./config.js";
import { buildReport, reportJson } from "./journal/report.js";
import { applyJournalEvent, createCursor, cursorView, type JournalCursor } from "./journal/store.js";
import { quoteSell } from "./pump/curve.js";
import type { Position } from "./types.js";

const PAGE = new URL("./dashboard/index.html", import.meta.url);
const PORT = Number(process.env.DASHBOARD_PORT ?? 8787);
const MINUTE = 60_000;

interface Activity {
  ts: number;
  kind: "skip" | "open" | "close" | "fill" | "session" | "note";
  tone: "neutral" | "good" | "bad" | "warn";
  title: string;
  detail: string;
  mint: string;
  mode: string;
}

interface StatPoint {
  ts: number;
  creates: number;
  trades: number;
  completes: number;
  unknown: number;
  failed: number;
  tracked: number;
}

interface Launch {
  ts: number;
  mint: string;
  symbol: string;
  name: string;
  reason: string;
  progressBps: number;
  uniqueBuyers: number;
  ageSec: number;
  mode: string;
}

const REASONS: Record<string, string> = {
  mayhem: "Mayhem mode",
  non_sol_quote: "Not a SOL pair",
  dev_sold: "Creator sold",
  lead_buyer_sold: "Lead buyer sold",
  bundled: "Bundled create",
  progress_too_high: "Curve too late",
  progress_too_low: "Curve too early",
  too_young: "Too young",
  few_buyers: "Too few buyers",
  buyer_concentration: "One wallet dominates",
  watch_expired: "Watch expired",
  top_holder: "Top holder too large",
  price_impact: "Price impact",
  round_trip: "Round trip too costly",
  quote_zero: "No quote",
  mint_authority: "Mint authority set",
  freeze_authority: "Freeze authority set",
  token2022_extension: "Unsafe token extension",
  graduated: "Graduated",
  too_old: "Too old",
  no_trade: "No trade yet",
  fee_floor: "Stop inside fees",
  thin_bid: "Bid too small",
  sell_pressure: "Sellers heavier than buyers",
  not_running: "Not up from create",
  extended: "Already extended",
  bid_stalled: "Bid stalled",
  no_momentum: "No momentum",
  scratch: "Scratch half",
  shock_cut: "Shock clip",
  lead_cut: "Lead clip",
  dev_cut: "Creator clip",
  stop_scale: "Second loss clip",
  curve_layout: "Unknown curve layout",
  curve_unreadable: "Curve unreadable",
  unknown_token_program: "Unknown token program",
  mint_uninitialized: "Mint uninitialized",
  risk_max_positions: "Position cap",
  risk_daily_loss: "Daily loss halt",
};

class JournalTail {
  private cursor: JournalCursor = createCursor();
  private offset = 0;
  private remainder = "";
  private activity: Activity[] = [];
  private positionKeys = new Map<string, string>();
  private logLine = "";
  private statsHistory: StatPoint[] = [];
  private launches: Launch[] = [];
  private sessionSkips = new Map<string, number>();
  private sessionSkipTotal = 0;
  private sessionStartedAt = 0;
  private sessionMode = "";
  private skipsByMode = new Map<string, number>();
  private lastEventTs = 0;

  sync(journalPath: string, logPath: string): void {
    this.readJournal(journalPath);
    this.logLine = lastLogLine(logPath);
  }

  snapshot(cfg: Config): string {
    const now = Date.now();
    const view = cursorView(this.cursor);
    const report = JSON.parse(
      reportJson(
        buildReport({
          generatedAt: now,
          uptimeMs: view.uptimeMs,
          sessionOpen: view.sessionOpen,
          positions: [...view.positions.values()],
          skipCounts: view.skipCounts,
          stats: view.stats,
          priorityFeeLamports: cfg.priorityFeeLamports,
        }),
      ),
    ) as unknown;
    const desk = buildDesk({
      now,
      cfg,
      positions: view.positions,
      stats: view.stats,
      statsHistory: this.statsHistory,
      launches: this.launches,
      sessionSkips: this.sessionSkips,
      sessionSkipTotal: this.sessionSkipTotal,
      sessionStartedAt: this.sessionStartedAt,
      sessionMode: this.sessionMode,
      skipsByMode: this.skipsByMode,
      lastEventTs: this.lastEventTs,
      badLines: view.badLines,
      journalBytes: this.offset,
      kill: fs.existsSync(cfg.paths.kill),
    });
    return JSON.stringify({
      report,
      activity: this.activity.slice(-80).reverse(),
      logLine: this.logLine,
      journalBytes: this.offset,
      desk,
    });
  }

  private resetDesk(): void {
    this.cursor = createCursor();
    this.offset = 0;
    this.remainder = "";
    this.activity = [];
    this.positionKeys.clear();
    this.statsHistory = [];
    this.launches = [];
    this.sessionSkips = new Map();
    this.sessionSkipTotal = 0;
    this.sessionStartedAt = 0;
    this.sessionMode = "";
    this.skipsByMode = new Map();
    this.lastEventTs = 0;
  }

  private readJournal(file: string): void {
    if (!fs.existsSync(file)) return;
    const stat = fs.statSync(file);
    if (stat.size < this.offset) this.resetDesk();
    if (stat.size === this.offset) return;
    const length = stat.size - this.offset;
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, length, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    this.offset = stat.size;
    const text = this.remainder + buf.toString("utf8");
    const endsWithNewline = text.endsWith("\n");
    const lines = text.split(/\r?\n/);
    this.remainder = endsWithNewline ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      if (line.trim() === "") continue;
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        applyJournalEvent(this.cursor, event);
        this.note(event);
      } catch {
        this.cursor.badLines += 1;
      }
    }
  }

  private note(event: Record<string, unknown>): void {
    const ts = Number(event.ts ?? 0);
    if (Number.isFinite(ts) && ts > this.lastEventTs) this.lastEventTs = ts;
    if (event.type === "session_start") {
      this.statsHistory = [];
      this.sessionSkips = new Map();
      this.sessionSkipTotal = 0;
      this.sessionStartedAt = ts;
      this.sessionMode = String(event.mode ?? "conservative");
      this.skipsByMode = new Map();
      this.push({
        ts,
        kind: "session",
        tone: "neutral",
        title: "Session started",
        detail: "Uptime counts only while the process is running",
        mint: "",
        mode: "",
      });
      return;
    }
    if (event.type === "session_end") {
      this.push({
        ts,
        kind: "session",
        tone: "neutral",
        title: "Session ended",
        detail: "Uptime counts only while the process is running",
        mint: "",
        mode: "",
      });
      return;
    }
    if (event.type === "note") {
      this.push({
        ts,
        kind: "note",
        tone: "neutral",
        title: "Note",
        detail: String(event.message ?? ""),
        mint: "",
        mode: "",
      });
      return;
    }
    if (event.type === "stats") {
      const point: StatPoint = {
        ts,
        creates: Number(event.creates ?? 0),
        trades: Number(event.trades ?? 0),
        completes: Number(event.completes ?? 0),
        unknown: Number(event.unknown ?? 0),
        failed: Number(event.failed ?? 0),
        tracked: Number(event.tracked ?? 0),
      };
      const last = this.statsHistory[this.statsHistory.length - 1];
      if (last && point.creates < last.creates) this.statsHistory = [];
      this.statsHistory.push(point);
      if (this.statsHistory.length > 1_500) this.statsHistory.splice(0, this.statsHistory.length - 1_500);
      return;
    }
    if (event.type === "skip") {
      const reason = String(event.reason ?? "unknown");
      this.sessionSkips.set(reason, (this.sessionSkips.get(reason) ?? 0) + 1);
      this.sessionSkipTotal += 1;
      const skipMode = String(event.mode ?? "");
      if (skipMode) this.skipsByMode.set(skipMode, (this.skipsByMode.get(skipMode) ?? 0) + 1);
      this.launches.push({
        ts,
        mint: String(event.mint ?? ""),
        symbol: String(event.symbol ?? ""),
        name: String(event.name ?? ""),
        reason,
        progressBps: Number(event.progressBps ?? 0),
        uniqueBuyers: Number(event.uniqueBuyers ?? 0),
        ageSec: Number(event.ageSec ?? 0),
        mode: skipMode,
      });
      this.trimLaunches(ts);
      this.push({
        ts,
        kind: "skip",
        tone: "warn",
        title: `${botName(String(event.mode ?? ""))} ${String(event.symbol || "—")} skipped`,
        detail: `${labelReason(reason)} · ${String(event.name ?? "")}`,
        mint: String(event.mint ?? ""),
        mode: skipMode,
      });
      return;
    }
    if (event.type !== "position" || !event.position || typeof event.position !== "object") return;
    const position = event.position as Record<string, unknown>;
    const mint = String(position.mint ?? "");
    const fills = Array.isArray(position.fills) ? position.fills.length : 0;
    const status = String(position.status ?? "open");
    const mode = String(position.mode ?? "");
    const bookKey = `${mode}:${mint}`;
    const key = `${status}:${fills}:${String(position.closeReason ?? "")}`;
    if (this.positionKeys.get(bookKey) === key) return;
    this.positionKeys.set(bookKey, key);
    const symbol = String(position.symbol || mint.slice(0, 4));
    const pnl = walletPnl(asPosition(position));
    if (status === "closed") {
      this.push({
        ts,
        kind: "close",
        tone: pnl >= 0n ? "good" : "bad",
        title: `${botName(mode)} ${symbol} closed`,
        detail: `${formatSigned(pnl)} SOL · ${String(position.closeReason ?? "flat")}`,
        mint,
        mode,
      });
      return;
    }
    this.push({
      ts,
      kind: fills > 1 ? "fill" : "open",
      tone: "neutral",
      title: fills > 1 ? `${botName(mode)} ${symbol} reduced` : `${botName(mode)} ${symbol} opened`,
      detail: fills > 1 ? `${fills} fills` : `Spent ${formatSigned(BigInt(String(position.quoteSpent ?? "0")))} SOL`,
      mint,
      mode,
    });
  }

  private trimLaunches(now: number): void {
    const cutoff = now - 30 * MINUTE;
    let drop = 0;
    while (drop < this.launches.length - 400 && this.launches[drop].ts < cutoff) drop += 1;
    if (drop > 0) this.launches.splice(0, drop);
    if (this.launches.length > 5_000) this.launches.splice(0, this.launches.length - 5_000);
  }

  private push(item: Activity): void {
    this.activity.push(item);
    if (this.activity.length > 800) this.activity.splice(0, this.activity.length - 800);
  }
}

function asPosition(position: Record<string, unknown>): Position {
  return {
    quoteSpent: BigInt(String(position.quoteSpent ?? "0")),
    quoteReceived: BigInt(String(position.quoteReceived ?? "0")),
    priorityFees: BigInt(String(position.priorityFees ?? "0")),
  } as Position;
}

const BOTS = [
  { id: "scalping", name: "Mine", detail: "Confidence size around 0.5 SOL. Clipped sells, runner kept." },
  { id: "selective", name: "Selective", detail: "0.05 SOL after 5 buyers and 3s of net buying. Half off at +8%, flat by 15s." },
  { id: "scalper", name: "Scalper", detail: "0.02 SOL. Half off at +4%, flat by 3s. Two positions." },
  { id: "launch_risk", name: "Launch", detail: "0.01 SOL after the first trade. Full exit at +6%, −3%, or 2s." },
];

function botName(id: string): string {
  return BOTS.find((bot) => bot.id === id)?.name ?? id;
}

function labelReason(reason: string): string {
  return REASONS[reason] ?? reason.replaceAll("_", " ");
}

function formatSigned(lamports: bigint): string {
  const text = formatSol(lamports);
  return lamports > 0n ? `+${text}` : text;
}

function openMark(position: Position, priority: bigint): bigint {
  if (position.tokensRemaining <= 0n) return walletPnl(position);
  const sold = quoteSell(position.shadow, position.tokensRemaining, {
    protocol: position.feeProtocolBps,
    creator: position.feeCreatorBps,
  });
  return liquidationPnl(position, sold?.net ?? 0n, priority);
}

function ratePerMin(history: StatPoint[], field: "creates" | "trades" | "completes", windowMs: number, now: number): number | null {
  if (history.length < 2) return null;
  const latest = history[history.length - 1];
  const cutoff = now - windowMs;
  let base = history[0];
  for (const point of history) {
    if (point.ts <= cutoff) base = point;
    else break;
  }
  if (base === latest) base = history[history.length - 2];
  const elapsed = latest.ts - base.ts;
  if (elapsed < Math.max(20_000, windowMs * 0.5)) return null;
  return ((latest[field] - base[field]) / elapsed) * MINUTE;
}

function flowSeries(history: StatPoint[]): { ts: number; creates: number; trades: number; completes: number; tracked: number }[] {
  const out: { ts: number; creates: number; trades: number; completes: number; tracked: number }[] = [];
  for (let i = 1; i < history.length; i += 1) {
    const prev = history[i - 1];
    const next = history[i];
    const minutes = (next.ts - prev.ts) / MINUTE;
    if (minutes <= 0 || minutes > 10) continue;
    out.push({
      ts: next.ts,
      creates: round2((next.creates - prev.creates) / minutes),
      trades: round2((next.trades - prev.trades) / minutes),
      completes: round2((next.completes - prev.completes) / minutes),
      tracked: next.tracked,
    });
  }
  return out.slice(-90);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function countReasons(rows: Launch[]): { reason: string; label: string; count: number }[] {
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.reason, (map.get(row.reason) ?? 0) + 1);
  return [...map.entries()]
    .map(([reason, count]) => ({ reason, label: labelReason(reason), count }))
    .sort((a, b) => b.count - a.count);
}

function bucket(rows: Launch[], pick: (row: Launch) => number, edges: { label: string; max: number }[]): { label: string; count: number }[] {
  const counts = edges.map((edge) => ({ label: edge.label, count: 0 }));
  for (const row of rows) {
    const value = pick(row);
    const index = edges.findIndex((edge) => value <= edge.max);
    const slot = index === -1 ? counts.length - 1 : index;
    counts[slot].count += 1;
  }
  return counts;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function share(rows: Launch[], reasons: string[]): number | null {
  if (rows.length === 0) return null;
  const hit = rows.filter((row) => reasons.includes(row.reason)).length;
  return hit / rows.length;
}

function buildDesk(args: {
  now: number;
  cfg: Config;
  positions: Map<string, Position>;
  stats: { creates: number; trades: number; completes: number; unknown: number; failed: number; tracked: number };
  statsHistory: StatPoint[];
  launches: Launch[];
  sessionSkips: Map<string, number>;
  sessionSkipTotal: number;
  sessionStartedAt: number;
  sessionMode: string;
  skipsByMode: Map<string, number>;
  lastEventTs: number;
  badLines: number;
  journalBytes: number;
  kill: boolean;
}): unknown {
  const since = (ms: number) => args.launches.filter((row) => row.ts >= args.now - ms);
  const m5 = since(5 * MINUTE);
  const m15 = since(15 * MINUTE);
  const latest = args.statsHistory[args.statsHistory.length - 1];
  const creates5 = ratePerMin(args.statsHistory, "creates", 5 * MINUTE, args.now);
  const mayhemShare = share(m5, ["mayhem"]);
  const nonSolShare = share(m5, ["non_sol_quote"]);
  const ageMs = args.lastEventTs > 0 ? Math.max(0, args.now - args.lastEventTs) : null;
  const regime = regimeOf(creates5, mayhemShare, nonSolShare, ageMs);
  let exposure = 0n;
  let daily = 0n;
  let open = 0;
  const day = utcDay(args.now);
  for (const position of args.positions.values()) {
    if (position.status === "closed") {
      if (position.closedAt != null && utcDay(position.closedAt) === day) daily += walletPnl(position);
      continue;
    }
    open += 1;
    exposure += position.quoteSpent;
    const mark = openMark(position, args.cfg.priorityFeeLamports);
    if (mark < 0n) daily += mark;
  }
  const entered = args.positions.size;
  const tracked = latest?.tracked ?? args.stats.tracked;
  const accounted = args.sessionSkipTotal + tracked;
  const windows = [1, 5, 15].map((minutes) => ({
    label: `${minutes}m`,
    creates: ratePerMin(args.statsHistory, "creates", minutes * MINUTE, args.now),
    trades: ratePerMin(args.statsHistory, "trades", minutes * MINUTE, args.now),
    completes: ratePerMin(args.statsHistory, "completes", minutes * MINUTE, args.now),
  }));
  const sessionMinutes = args.statsHistory.length >= 2 ? (args.statsHistory[args.statsHistory.length - 1].ts - args.statsHistory[0].ts) / MINUTE : 0;
  windows.push({
    label: "session",
    creates: sessionMinutes >= 0.25 ? round2(args.stats.creates / sessionMinutes) : null,
    trades: sessionMinutes >= 0.25 ? round2(args.stats.trades / sessionMinutes) : null,
    completes: sessionMinutes >= 0.25 ? round2(args.stats.completes / sessionMinutes) : null,
  });
  const instant = new Set(["mayhem", "non_sol_quote", "quote_zero"]);
  const watched15 = m15.filter((row) => !instant.has(row.reason));
  const progressEdges = [
    { label: "<15%", max: 1_499 },
    { label: "15–40%", max: 4_000 },
    { label: "40–70%", max: 7_000 },
    { label: "70%+", max: Number.POSITIVE_INFINITY },
  ];
  const buyerEdges = [
    { label: "0", max: 0 },
    { label: "1–3", max: 3 },
    { label: "4–7", max: 7 },
    { label: "8–15", max: 15 },
    { label: "16+", max: Number.POSITIVE_INFINITY },
  ];
  const cfg = args.cfg;
  const hours = args.sessionStartedAt > 0 ? Math.max(0, args.now - args.sessionStartedAt) / 3_600_000 : 0;
  const bots = BOTS.map((bot) => {
    let open = 0;
    let closed = 0;
    let wins = 0;
    let pnl = 0n;
    let hold = 0;
    for (const position of args.positions.values()) {
      if (position.mode !== bot.id) continue;
      if (position.status !== "closed") {
        open += 1;
        const mark = openMark(position, cfg.priorityFeeLamports);
        pnl += mark;
        continue;
      }
      closed += 1;
      const realized = walletPnl(position);
      pnl += realized;
      if (realized > 0n) wins += 1;
      if (position.closedAt != null) hold += Math.max(0, position.closedAt - position.openedAt);
    }
    return {
      id: bot.id,
      name: bot.name,
      detail: bot.detail,
      open,
      closed,
      wins,
      winRatePct: closed === 0 ? null : round2((wins / closed) * 100),
      pnlLamports: pnl.toString(),
      perHourLamports: hours >= 1 / 60 ? Math.round(Number(pnl) / hours).toString() : null,
      avgHoldSec: closed === 0 ? null : Math.round(hold / closed / 1000),
      skips: args.skipsByMode.get(bot.id) ?? 0,
    };
  });
  return {
    now: args.now,
    bots,
    regime,
    windows: windows.map((row) => ({
      ...row,
      creates: row.creates == null ? null : round2(row.creates),
      trades: row.trades == null ? null : round2(row.trades),
      completes: row.completes == null ? null : round2(row.completes),
    })),
    tracked,
    creates: args.stats.creates,
    trades: args.stats.trades,
    completes: args.stats.completes,
    unknown: args.stats.unknown,
    failed: args.stats.failed,
    entered,
    open,
    exposureLamports: exposure.toString(),
    dailyLamports: daily.toString(),
    dailyLimitLamports: cfg.dailyLossLamports.toString(),
    entriesHalted: daily <= -cfg.dailyLossLamports,
    uptimeTargetMs: MIN_SIM_UPTIME_MS,
    closedTarget: MIN_CLOSED_TRADES,
    repeats: Math.max(0, args.stats.creates - accounted),
    sessionSkips: args.sessionSkipTotal,
    sessionStartedAt: args.sessionStartedAt,
    mix5: countReasons(m5),
    mix15: countReasons(m15),
    mixSession: [...args.sessionSkips.entries()]
      .map(([reason, count]) => ({ reason, label: labelReason(reason), count }))
      .sort((a, b) => b.count - a.count),
    mayhemShare,
    nonSolShare,
    bundleShare: share(m5, ["bundled"]),
    progress: bucket(watched15, (row) => row.progressBps, progressEdges),
    buyers: bucket(watched15, (row) => row.uniqueBuyers, buyerEdges),
    medianProgressPct: (() => {
      const value = median(watched15.map((row) => row.progressBps));
      return value == null ? null : round2(value / 100);
    })(),
    medianBuyers: median(watched15.map((row) => row.uniqueBuyers)),
    medianAgeSec: median(watched15.map((row) => row.ageSec)),
    sample15: m15.length,
    watched15: watched15.length,
    tape: args.launches.slice(-240).reverse().map((row) => ({
      ts: row.ts,
      mint: row.mint,
      symbol: row.symbol || "—",
      name: row.name,
      reason: row.reason,
      label: labelReason(row.reason),
      progressPct: round2(row.progressBps / 100),
      buyers: row.uniqueBuyers,
      ageSec: row.ageSec,
      mode: row.mode,
      bot: botName(row.mode),
    })),
    mixByBot: Object.fromEntries(BOTS.map((bot) => [bot.id, countReasons(m15.filter((row) => row.mode === bot.id))])),
    flow: flowSeries(args.statsHistory),
    feed: {
      lastEventTs: args.lastEventTs,
      ageMs,
      badLines: args.badLines,
      journalBytes: args.journalBytes,
      kill: args.kill,
    },
    rules: {
      mode: args.sessionMode || cfg.mode,
      allowMayhem: cfg.allowMayhem,
      sizeSol: formatSol(cfg.simSizeLamports),
      dailyLossSol: formatSol(cfg.dailyLossLamports),
      maxPositions: cfg.maxPositions,
      minAgeSec: cfg.minAgeSec,
      maxWatchSec: cfg.maxWatchSec,
      minProgressPct: cfg.minProgressBps / 100,
      maxProgressPct: cfg.maxProgressBps / 100,
      graduationExitPct: cfg.graduationExitBps / 100,
      minUniqueBuyers: cfg.minUniqueBuyers,
      maxTopBuyerPct: cfg.maxTopBuyerBps / 100,
      maxTopHolderPct: cfg.maxTopHolderBps / 100,
      bundleNonCreatorBuyers: cfg.bundleNonCreatorBuyers,
      maxImpactPct: cfg.maxPriceImpactBps / 100,
      maxRoundTripPct: cfg.maxRoundTripLossBps / 100,
      fillDelaySlots: cfg.fillDelaySlots,
      fillTimeoutMs: cfg.fillTimeoutMs,
      stopPct: cfg.stopLossBps / 100,
      tp1Pct: cfg.tp1Bps / 100,
      tp1SellPct: cfg.tp1SellBps / 100,
      tp2Pct: cfg.tp2Bps / 100,
      tp2SellPct: cfg.tp2SellBps / 100,
      trailPct: cfg.trailBps / 100,
      maxHoldSec: cfg.maxHoldSec,
      shockPct: cfg.emergencySellBps / 100,
      scaleOut: cfg.scaleOut,
      minBuyQuoteSol: formatSol(cfg.minBuyQuoteLamports),
      maxSellToBuyPct: cfg.maxSellToBuyBps / 100,
      minUpPct: cfg.minUpBps / 100,
      maxUpPct: cfg.maxUpBps / 100,
      minConsecutiveBuys: cfg.minConsecutiveBuys,
      maxChasePct: cfg.maxChaseBps / 100,
      scratchAfterSec: cfg.scratchAfterSec,
      scratchBelowPct: cfg.scratchBelowBps / 100,
      protocolFeePct: cfg.defaultProtocolFeeBps / 100,
      creatorFeePct: cfg.defaultCreatorFeeBps / 100,
      liveFlag: cfg.liveFlag,
    },
  };
}

function regimeOf(
  creates5: number | null,
  mayhemShare: number | null,
  nonSolShare: number | null,
  ageMs: number | null,
): { id: string; label: string; detail: string } {
  if (ageMs != null && ageMs > 90_000) {
    return {
      id: "stale",
      label: "Feed quiet",
      detail: "No journal event for over 90 seconds. The watcher reconnects after a minute of log silence.",
    };
  }
  if (mayhemShare != null && mayhemShare >= 0.6) {
    return {
      id: "mayhem",
      label: "Mayhem tape",
      detail: "Most new coins in the last 5 minutes are mayhem mode.",
    };
  }
  if (nonSolShare != null && nonSolShare >= 0.35) {
    return {
      id: "quote",
      label: "Non-SOL flow",
      detail: "A large share of new coins are not quoted in SOL. Those pairs are skipped.",
    };
  }
  if (creates5 != null && creates5 >= 8) {
    return {
      id: "hot",
      label: "Heavy launch flow",
      detail: "New coins are arriving quickly. The book still waits for age, buyers, and the safety checks.",
    };
  }
  if (creates5 != null && creates5 < 0.4) {
    return {
      id: "thin",
      label: "Thin tape",
      detail: "Few new coins in the last 5 minutes. Gates stay the same while the tape is quiet.",
    };
  }
  return {
    id: "mixed",
    label: "Mixed tape",
    detail: "Launches are being sorted by quote, mayhem, curve progress, buyers, and holder safety.",
  };
}

function lastLogLine(file: string): string {
  if (!fs.existsSync(file)) return "";
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - 8_000);
  const buf = Buffer.alloc(stat.size - start);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf, 0, buf.length, start);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buf.toString("utf8").trim().split(/\r?\n/);
  return lines[lines.length - 1] ?? "";
}

function main(): void {
  const cfg = loadConfig({ requireRpc: false });
  ensureDataDir(cfg.paths);
  const paths = dataPaths();
  const tail = new JournalTail();
  const server = http.createServer((req, res) => {
    const url = req.url?.split("?")[0] ?? "/";
    if (url === "/api/snapshot") {
      try {
        tail.sync(paths.journal, paths.log);
        const body = tail.snapshot(cfg);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(body);
      } catch (error) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(fs.readFileSync(PAGE));
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Dashboard http://127.0.0.1:${PORT}`);
  });
}

main();
