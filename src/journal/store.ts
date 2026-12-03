import fs from "node:fs";
import type { Fill, Position, Reserves, RunStats, SkipRecord } from "../types.js";
import { log } from "../log.js";

interface ReservesJson {
  virtualToken: string;
  virtualQuote: string;
  realToken: string;
  realQuote: string;
}

function reservesToJson(reserves: Reserves): ReservesJson {
  return {
    virtualToken: reserves.virtualToken.toString(),
    virtualQuote: reserves.virtualQuote.toString(),
    realToken: reserves.realToken.toString(),
    realQuote: reserves.realQuote.toString(),
  };
}

function reservesFromJson(value: ReservesJson): Reserves {
  return {
    virtualToken: BigInt(value.virtualToken),
    virtualQuote: BigInt(value.virtualQuote),
    realToken: BigInt(value.realToken),
    realQuote: BigInt(value.realQuote),
  };
}

function fillToJson(fill: Fill): Record<string, unknown> {
  return {
    ...fill,
    tokenAmount: fill.tokenAmount.toString(),
    quoteWallet: fill.quoteWallet.toString(),
    curveFee: fill.curveFee.toString(),
    priorityFee: fill.priorityFee.toString(),
  };
}

function fillFromJson(value: Record<string, unknown>): Fill {
  return {
    side: value.side === "sell" ? "sell" : "buy",
    reason: String(value.reason ?? ""),
    ts: Number(value.ts ?? 0),
    slot: Number(value.slot ?? 0),
    tokenAmount: BigInt(String(value.tokenAmount ?? "0")),
    quoteWallet: BigInt(String(value.quoteWallet ?? "0")),
    curveFee: BigInt(String(value.curveFee ?? "0")),
    priorityFee: BigInt(String(value.priorityFee ?? "0")),
    priceSol: Number(value.priceSol ?? 0),
    progressBps: Number(value.progressBps ?? 0),
    source: value.source === "account_poll" || value.source === "last_shadow" ? value.source : "delayed_trade",
  };
}

export function positionToJson(position: Position): Record<string, unknown> {
  return {
    ...position,
    quoteSpent: position.quoteSpent.toString(),
    quoteReceived: position.quoteReceived.toString(),
    curveFees: position.curveFees.toString(),
    priorityFees: position.priorityFees.toString(),
    tokensBought: position.tokensBought.toString(),
    tokensRemaining: position.tokensRemaining.toString(),
    initialRealToken: position.initialRealToken.toString(),
    buyQuoteLamports: position.buyQuoteLamports.toString(),
    shadow: reservesToJson(position.shadow),
    lastChain: reservesToJson(position.lastChain),
    fills: position.fills.map(fillToJson),
  };
}

export function positionFromJson(value: Record<string, unknown>): Position {
  const shadow = reservesFromJson(value.shadow as ReservesJson);
  const lastChain = reservesFromJson(value.lastChain as ReservesJson);
  const fills = Array.isArray(value.fills) ? value.fills.map((fill) => fillFromJson(fill as Record<string, unknown>)) : [];
  return {
    mode: String(value.mode ?? "conservative"),
    mayhem: Boolean(value.mayhem),
    sameSlotBuyers: Number(value.sameSlotBuyers ?? 0),
    leadSoldAtEntry: Boolean(value.leadSoldAtEntry),
    safetyChecked: value.safetyChecked === false ? false : true,
    mint: String(value.mint),
    symbol: String(value.symbol ?? ""),
    name: String(value.name ?? ""),
    creator: String(value.creator ?? ""),
    quoteMint: String(value.quoteMint ?? ""),
    decimals: Number(value.decimals ?? 6),
    openedAt: Number(value.openedAt ?? 0),
    closedAt: value.closedAt == null ? null : Number(value.closedAt),
    status: value.status === "closed" ? "closed" : "open",
    quoteSpent: BigInt(String(value.quoteSpent ?? "0")),
    quoteReceived: BigInt(String(value.quoteReceived ?? "0")),
    curveFees: BigInt(String(value.curveFees ?? "0")),
    priorityFees: BigInt(String(value.priorityFees ?? "0")),
    tokensBought: BigInt(String(value.tokensBought ?? "0")),
    tokensRemaining: BigInt(String(value.tokensRemaining ?? "0")),
    entryPriceSol: Number(value.entryPriceSol ?? 0),
    signalPriceSol: Number(value.signalPriceSol ?? 0),
    entrySlippageBps: Number(value.entrySlippageBps ?? 0),
    mfeBps: Number(value.mfeBps ?? 0),
    maeBps: Number(value.maeBps ?? 0),
    peakPriceSol: Number(value.peakPriceSol ?? 0),
    tp1Done: Boolean(value.tp1Done),
    tp2Done: Boolean(value.tp2Done),
    tp3Done: Boolean(value.tp3Done),
    defenseStage: Number(value.defenseStage ?? 0),
    confidence: Number(value.confidence ?? 0),
    confidenceNotes: String(value.confidenceNotes ?? ""),
    upFromCreateBps: Number(value.upFromCreateBps ?? 0),
    consecutiveBuys: Number(value.consecutiveBuys ?? 0),
    sellToBuyBps: Number(value.sellToBuyBps ?? 0),
    buyQuoteLamports: BigInt(String(value.buyQuoteLamports ?? "0")),
    exitReasons: Array.isArray(value.exitReasons) ? value.exitReasons.map(String) : [],
    closeReason: value.closeReason == null ? null : String(value.closeReason),
    fills,
    shadow,
    lastChain,
    uniqueBuyersAtEntry: Number(value.uniqueBuyersAtEntry ?? 0),
    progressInBps: Number(value.progressInBps ?? 0),
    progressOutBps: value.progressOutBps == null ? null : Number(value.progressOutBps),
    feeProtocolBps: Number(value.feeProtocolBps ?? 95),
    feeCreatorBps: Number(value.feeCreatorBps ?? 30),
    feeKnown: Boolean(value.feeKnown),
    topHolderBps: Number(value.topHolderBps ?? 0),
    bondingCurve: String(value.bondingCurve ?? ""),
    initialRealToken: BigInt(String(value.initialRealToken ?? "0")),
  };
}

export interface Replay {
  uptimeMs: number;
  sessionOpen: boolean;
  positions: Map<string, Position>;
  skipCounts: Map<string, number>;
  skipTotal: number;
  stats: RunStats;
  badLines: number;
}

export interface JournalCursor {
  uptimeMs: number;
  sessionStart: number | null;
  lastTs: number | null;
  positions: Map<string, Position>;
  skipCounts: Map<string, number>;
  skipTotal: number;
  stats: RunStats;
  badLines: number;
}

export function createCursor(): JournalCursor {
  return {
    uptimeMs: 0,
    sessionStart: null,
    lastTs: null,
    positions: new Map(),
    skipCounts: new Map(),
    skipTotal: 0,
    stats: emptyStats(),
    badLines: 0,
  };
}

export function cursorView(cursor: JournalCursor): Replay {
  let uptimeMs = cursor.uptimeMs;
  if (cursor.sessionStart != null && cursor.lastTs != null) {
    uptimeMs += Math.max(0, cursor.lastTs - cursor.sessionStart);
  }
  return {
    uptimeMs,
    sessionOpen: cursor.sessionStart != null,
    positions: cursor.positions,
    skipCounts: cursor.skipCounts,
    skipTotal: cursor.skipTotal,
    stats: cursor.stats,
    badLines: cursor.badLines,
  };
}

export function applyJournalEvent(cursor: JournalCursor, event: Record<string, unknown>): void {
  const ts = Number(event.ts ?? 0);
  if (event.type === "session_start") {
    if (cursor.sessionStart != null && cursor.lastTs != null) {
      cursor.uptimeMs += Math.max(0, cursor.lastTs - cursor.sessionStart);
    }
    cursor.sessionStart = ts;
  } else if (event.type === "session_end") {
    if (cursor.sessionStart != null) cursor.uptimeMs += Math.max(0, ts - cursor.sessionStart);
    cursor.sessionStart = null;
  } else if (event.type === "skip") {
    const reason = String(event.reason ?? "unknown");
    cursor.skipCounts.set(reason, (cursor.skipCounts.get(reason) ?? 0) + 1);
    cursor.skipTotal += 1;
  } else if (event.type === "position" && event.position && typeof event.position === "object") {
    try {
      const position = positionFromJson(event.position as Record<string, unknown>);
      cursor.positions.set(`${position.mode}:${position.mint}`, position);
    } catch {
      cursor.badLines += 1;
    }
  } else if (event.type === "stats") {
    cursor.stats = {
      creates: Number(event.creates ?? 0),
      trades: Number(event.trades ?? 0),
      completes: Number(event.completes ?? 0),
      unknown: Number(event.unknown ?? 0),
      failed: Number(event.failed ?? 0),
      tracked: Number(event.tracked ?? 0),
    };
  }
  if (Number.isFinite(ts) && ts > 0) cursor.lastTs = ts;
}

export function emptyStats(): RunStats {
  return { creates: 0, trades: 0, completes: 0, unknown: 0, failed: 0, tracked: 0 };
}

export function replayJournal(text: string): Replay {
  const cursor = createCursor();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      applyJournalEvent(cursor, JSON.parse(line) as Record<string, unknown>);
    } catch {
      cursor.badLines += 1;
    }
  }
  return cursorView(cursor);
}

export class Journal {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  append(event: Record<string, unknown>): void {
    const line = `${JSON.stringify(event)}\n`;
    this.chain = this.chain
      .then(() => fs.promises.appendFile(this.file, line))
      .catch((error: unknown) => {
        log(`Journal write failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  }

  sessionStart(mode: string, ts = Date.now()): void {
    this.append({ type: "session_start", ts, mode });
  }

  sessionEnd(ts = Date.now()): void {
    this.append({ type: "session_end", ts });
  }

  heartbeat(ts = Date.now()): void {
    this.append({ type: "heartbeat", ts });
  }

  skip(record: SkipRecord): void {
    this.append({ type: "skip", ...record });
  }

  position(position: Position, ts = Date.now()): void {
    this.append({ type: "position", ts, position: positionToJson(position) });
  }

  stats(stats: RunStats, ts = Date.now()): void {
    this.append({ type: "stats", ts, ...stats });
  }

  note(message: string, ts = Date.now()): void {
    this.append({ type: "note", ts, message });
  }

  async flush(): Promise<void> {
    await this.chain;
  }
}
