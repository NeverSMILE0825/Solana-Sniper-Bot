import fs from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  cloneReserves,
  ensureDataDir,
  formatDuration,
  formatPctFromBps,
  formatSignedSol,
  formatSol,
  liquidationPnl,
  pnlBps,
  utcDay,
  walletPnl,
  type Config,
} from "./config.js";
import { inspectToken } from "./chain/safety.js";
import { PumpWatcher } from "./chain/watch.js";
import { applySellFill, forceClose, openPosition, sellQuantity } from "./execution/paper.js";
import { Journal, replayJournal } from "./journal/store.js";
import { buildReport, writeReport } from "./journal/report.js";
import { log, setLogFile } from "./log.js";
import { bondingCurvePda, isSolQuote } from "./pump/constants.js";
import { applyBuy, applyDelta, progressBps, quoteBuy, quoteSell, simulateRoundTrip, spotPriceSol } from "./pump/curve.js";
import { decodeBondingCurve, parseProgramLogs, type CreateEvent, type CurveAccount, type TradeEvent } from "./pump/decode.js";
import { entryAllowed } from "./risk/limits.js";
import { assessGate, topBuyerShareBps, type GateInput } from "./strategy/gates.js";
import { nextExit } from "./strategy/exit.js";
import { scoreEntry, sizeLamports } from "./strategy/size.js";
import { decideLab, LAB_PROFILES, labProfile, nextLabExit, type LabProfile } from "./strategy/lab.js";
import type { FillSource, Position, Reserves, RunStats } from "./types.js";

interface LabSlot {
  phase: "watch" | "pending" | "done";
  nextCheckAt: number;
  pending: {
    readySlot: number;
    signalPriceSol: number;
    scheduledAt: number;
  } | null;
}

interface Tracked {
  mint: string;
  name: string;
  symbol: string;
  creator: string;
  quoteMint: string;
  bondingCurve: string;
  seenAt: number;
  createdSlot: number;
  initialRealToken: bigint;
  reserves: Reserves;
  complete: boolean;
  mayhem: boolean;
  feeProtocol: number;
  feeCreator: number;
  feeKnown: boolean;
  buyers: Set<string>;
  buyVolume: Map<string, bigint>;
  uncountedBuyVolume: bigint;
  sameSlotBuyers: Set<string>;
  sold: Set<string>;
  buyQuote: bigint;
  sellQuote: bigint;
  consecutiveBuys: number;
  createPriceSol: number;
  firstTradeAt: number | null;
  prints: { ts: number; buy: boolean; quote: bigint; user: string }[];
  scalpDone: boolean;
  labs: Map<string, LabSlot>;
  progress: number;
  phase: "watch" | "pending" | "entered";
  checking: boolean;
  filling: boolean;
  updatedDuringFill: boolean;
  nextCheckAt: number;
  decimals: number;
  pending: {
    readySlot: number;
    signalPriceSol: number;
    scheduledAt: number;
    topHolderBps: number;
    safetyChecked: boolean;
    spendLamports: bigint;
    confidence: number;
    confidenceNotes: string;
  } | null;
}

export function runBot(cfg: Config): { stopped: Promise<void>; stop: (reason: string) => Promise<void> } {
  ensureDataDir(cfg.paths);
  setLogFile(cfg.paths.log);
  const existing = fs.existsSync(cfg.paths.journal) ? fs.readFileSync(cfg.paths.journal, "utf8") : "";
  const replay = replayJournal(existing);
  const journal = new Journal(cfg.paths.journal);
  const connection = new Connection(cfg.rpcUrl, { commitment: "confirmed", wsEndpoint: cfg.wsUrl });
  const book = new Map<string, Tracked>();
  const positions = new Map<string, Position>(replay.positions);
  const skipCounts = replay.skipCounts;
  const stats: RunStats = { ...replay.stats };
  const seenSignatures: string[] = [];
  const seenSignatureSet = new Set<string>();
  const seenDiscs = new Set<string>();
  let lastSlot = 0;
  let stopping = false;
  let ticking = false;
  let lastHeartbeat = Date.now();
  let inFlight = 0;
  const rpcWaiters: Array<() => void> = [];
  const sessionStartedAt = Date.now();
  const uptimeBase = replay.uptimeMs;
  let resolveStopped: () => void = () => undefined;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  function uptimeMs(): number {
    return uptimeBase + (Date.now() - sessionStartedAt);
  }

  function feeOf(token: Tracked) {
    return { protocol: token.feeProtocol, creator: token.feeCreator };
  }

  function rememberSignature(signature: string): boolean {
    if (seenSignatureSet.has(signature)) return false;
    seenSignatureSet.add(signature);
    seenSignatures.push(signature);
    if (seenSignatures.length > 5_000) {
      const old = seenSignatures.shift();
      if (old) seenSignatureSet.delete(old);
    }
    return true;
  }

  function schedule<T>(work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const run = () => {
        inFlight += 1;
        work().then(resolve, reject).finally(() => {
          inFlight -= 1;
          const next = rpcWaiters.shift();
          if (next) next();
        });
      };
      if (inFlight < 2) run();
      else rpcWaiters.push(run);
    });
  }

  function counts(): { open: number; pending: number } {
    let open = 0;
    let pending = 0;
    for (const position of positions.values()) if (position.status === "open") open += 1;
    for (const token of book.values()) if (token.phase === "pending") pending += 1;
    return { open, pending };
  }

  function dailyMark(now: number): bigint {
    const day = utcDay(now);
    let pnl = 0n;
    for (const position of positions.values()) {
      if (position.mode !== cfg.mode) continue;
      if (position.status === "closed") {
        if (position.closedAt != null && utcDay(position.closedAt) === day) pnl += walletPnl(position);
        continue;
      }
      const mark = openMark(position);
      if (mark < 0n) pnl += mark;
    }
    return pnl;
  }

  function logDecision(position: Position, action: string, detail: string): void {
    log(
      `${action} ${position.symbol || position.mint} spent=${formatSol(position.quoteSpent)} conf=${position.confidence} [${position.confidenceNotes}] ${detail} mfe=${formatPctFromBps(position.mfeBps)} mae=${formatPctFromBps(position.maeBps)} buyers=${position.uniqueBuyersAtEntry} up=${(position.upFromCreateBps / 100).toFixed(1)}% streak=${position.consecutiveBuys} sell/buy=${(position.sellToBuyBps / 100).toFixed(0)}% mayhem=${position.mayhem ? "yes" : "no"} progress=${(position.progressInBps / 100).toFixed(1)}%`,
    );
  }

  function openMark(position: Position): bigint {
    if (position.tokensRemaining <= 0n) return walletPnl(position);
    const sold = quoteSell(position.shadow, position.tokensRemaining, {
      protocol: position.feeProtocolBps,
      creator: position.feeCreatorBps,
    });
    return liquidationPnl(position, sold?.net ?? 0n, BigInt(cfg.priorityFeeLamports));
  }

  function upFromCreateBps(token: Tracked): number {
    if (token.createPriceSol <= 0) return 0;
    return Math.round((spotPriceSol(token.reserves, token.decimals) / token.createPriceSol - 1) * 10_000);
  }

  function sellToBuyBps(token: Tracked): number {
    if (token.buyQuote <= 0n) return 10_000;
    return Number((token.sellQuote * 10_000n) / token.buyQuote);
  }

  function fitSpend(token: Tracked, want: bigint): bigint | null {
    const floor = (cfg.simSizeLamports * 2n) / 5n;
    const candidates = [want, (want * 7n) / 10n, want / 2n, floor];
    const seen = new Set<string>();
    for (const spend of candidates) {
      if (spend < floor) continue;
      const key = spend.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const round = simulateRoundTrip(
        token.reserves,
        spend,
        feeOf(token),
        cfg.maxPriceImpactBps,
        cfg.maxRoundTripLossBps,
      );
      if (round.ok) return spend;
    }
    return null;
  }

  function leadBuyer(token: Tracked): string | null {
    let lead: string | null = null;
    let max = 0n;
    for (const [user, volume] of token.buyVolume) {
      if (volume > max) {
        max = volume;
        lead = user;
      }
    }
    return lead;
  }

  function gateInput(token: Tracked): GateInput {
    const lead = leadBuyer(token);
    return {
      ageSec: (Date.now() - token.seenAt) / 1000,
      quoteIsSol: isSolQuote(token.quoteMint),
      mayhem: token.mayhem,
      complete: token.complete,
      devSold: token.creator !== "" && token.sold.has(token.creator),
      leadSold: lead != null && token.sold.has(lead),
      sameSlotNonCreatorBuyers: token.sameSlotBuyers.size,
      progressBps: token.progress,
      uniqueBuyers: token.buyers.size,
      topBuyerShareBps: topBuyerShareBps(token.buyVolume.values(), token.uncountedBuyVolume),
      buyQuote: token.buyQuote,
      sellQuote: token.sellQuote,
      upFromCreateBps:
        token.createPriceSol > 0
          ? Math.round((spotPriceSol(token.reserves, token.decimals) / token.createPriceSol - 1) * 10_000)
          : 0,
      consecutiveBuys: token.consecutiveBuys,
    };
  }

  function positionKey(mode: string, mint: string): string {
    return `${mode}:${mint}`;
  }

  function positionsFor(mint: string): Position[] {
    const rows: Position[] = [];
    for (const position of positions.values()) if (position.mint === mint) rows.push(position);
    return rows;
  }

  function skip(token: Tracked, mode: string, reason: string): void {
    const ageSec = Math.round((Date.now() - token.seenAt) / 1000);
    journal.skip({
      ts: Date.now(),
      mint: token.mint,
      symbol: token.symbol,
      name: token.name,
      reason,
      progressBps: token.progress,
      uniqueBuyers: token.buyers.size,
      ageSec,
      mode,
    });
    skipCounts.set(reason, (skipCounts.get(reason) ?? 0) + 1);
  }

  function dropIfIdle(token: Tracked): void {
    if (positionsFor(token.mint).some((position) => position.status === "open")) return;
    if (!token.scalpDone && token.phase !== "entered") return;
    for (const slot of token.labs.values()) if (slot.phase !== "done") return;
    book.delete(token.mint);
  }

  function reject(token: Tracked, reason: string): void {
    if (token.phase === "entered" || token.scalpDone) return;
    token.scalpDone = true;
    token.phase = "watch";
    token.pending = null;
    skip(token, cfg.mode, reason);
    dropIfIdle(token);
  }

  function rejectLab(token: Tracked, id: string, reason: string): void {
    const slot = token.labs.get(id);
    if (!slot || slot.phase === "done") return;
    slot.phase = "done";
    slot.pending = null;
    skip(token, id, reason);
    dropIfIdle(token);
  }

  function publish(): void {
    stats.tracked = book.size;
    const report = buildReport({
      generatedAt: Date.now(),
      uptimeMs: uptimeMs(),
      sessionOpen: true,
      positions: [...positions.values()],
      skipCounts,
      stats,
      priorityFeeLamports: BigInt(cfg.priorityFeeLamports),
    });
    writeReport(cfg.paths, report);
  }

  function evaluate(position: Position, token: Tracked, slot: number, shock: boolean, source: FillSource): void {
    let shockLeft = shock;
    let changed = false;
    for (let step = 0; step < 6 && position.status === "open"; step += 1) {
      const spot = spotPriceSol(position.shadow, position.decimals);
      if (spot > position.peakPriceSol) position.peakPriceSol = spot;
      const mark = openMark(position);
      const bps = pnlBps(mark, position.quoteSpent);
      if (bps > position.mfeBps) position.mfeBps = bps;
      if (bps < position.maeBps) position.maeBps = bps;
      position.progressOutBps = token.progress;
      const lab = labProfile(position.mode);
      const decision = lab
        ? nextLabExit(
            {
              openedAt: position.openedAt,
              tp1Done: position.tp1Done,
              tp2Done: position.tp2Done,
              pnlBps: bps,
            },
            {
              now: Date.now(),
              devSold: token.creator !== "" && token.sold.has(token.creator),
              graduated: token.complete,
            },
            lab,
          )
        : nextExit(
        {
          openedAt: position.openedAt,
          tp1Done: position.tp1Done,
          tp2Done: position.tp2Done,
          tp3Done: position.tp3Done,
          defenseStage: position.defenseStage,
          peakPriceSol: position.peakPriceSol,
          pnlBps: bps,
          spotPriceSol: spot,
        },
        {
          now: Date.now(),
          devSold: token.creator !== "" && token.sold.has(token.creator),
          leadSold: (() => {
            const lead = leadBuyer(token);
            return lead != null && token.sold.has(lead);
          })(),
          graduated: token.complete || token.progress >= cfg.graduationExitBps,
          shock: shockLeft,
        },
        cfg,
      );
      shockLeft = false;
      if (decision.kind === "hold") break;
      const quantity =
        decision.kind === "sell_all"
          ? position.tokensRemaining
          : sellQuantity(position.tokensBought, position.tokensRemaining, decision.bps);
      if (quantity <= 0n) {
        if (decision.reason === "tp1") position.tp1Done = true;
        if (decision.reason === "tp2") position.tp2Done = true;
        changed = true;
        continue;
      }
      const sold = applySellFill(
        position,
        quantity,
        decision.reason,
        BigInt(cfg.priorityFeeLamports),
        source,
        slot,
        Date.now(),
      );
      if (!sold) {
        if (decision.kind === "sell_all") forceClose(position, "unsellable", Date.now());
        changed = true;
        logDecision(position, "UNSELLABLE", decision.reason);
        break;
      }
      changed = true;
      const clip = decision.kind === "sell_all" ? 10_000 : decision.bps;
      const remainPct = position.tokensBought > 0n ? Number((position.tokensRemaining * 10_000n) / position.tokensBought) / 100 : 0;
      if (position.tokensRemaining === 0n) {
        const pnl = walletPnl(position);
        logDecision(
          position,
          "CLOSED",
          `${formatSignedSol(pnl)} SOL (${formatPctFromBps(pnlBps(pnl, position.quoteSpent))}) ${position.closeReason} clip=${(clip / 100).toFixed(0)}% left=0% hold=${Math.round((Date.now() - position.openedAt) / 1000)}s`,
        );
        break;
      }
      logDecision(position, "SELL", `${decision.reason} clip=${(clip / 100).toFixed(0)}% left=${remainPct.toFixed(0)}% mark=${formatPctFromBps(bps)}`);
    }
    if (changed) journal.position(position);
    if (position.status === "closed") dropIfIdle(token);
  }

  function fillEntry(token: Tracked, source: FillSource, slot: number): void {
    const pending = token.pending;
    if (!pending || token.phase === "entered") return;
    const used = counts();
    const risk = entryAllowed({
      openPositions: used.open,
      pendingEntries: Math.max(0, used.pending - 1),
      maxPositions: cfg.maxPositions,
      dailyMarkLamports: dailyMark(Date.now()),
      dailyLossLamports: cfg.dailyLossLamports,
    });
    if (!risk.ok) {
      token.pending = null;
      token.phase = "watch";
      token.nextCheckAt = Date.now() + 15_000;
      return;
    }
    if (cfg.maxChaseBps < 10_000 && pending.signalPriceSol > 0) {
      const spot = spotPriceSol(token.reserves, token.decimals);
      const chaseBps = Math.round((spot / pending.signalPriceSol - 1) * 10_000);
      if (chaseBps > cfg.maxChaseBps) {
        token.pending = null;
        token.phase = "watch";
        token.nextCheckAt = Date.now() + 3_000;
        return;
      }
    }
    let spend = pending.spendLamports;
    if (cfg.scaleOut) {
      const fitted = fitSpend(token, spend);
      if (fitted == null) {
        token.pending = null;
        token.phase = "watch";
        token.nextCheckAt = Date.now() + 5_000;
        return;
      }
      if (fitted < spend) {
        log(
          `SIZE ${token.symbol || token.mint} fill stepped ${formatSol(spend)} -> ${formatSol(fitted)} SOL conf=${pending.confidence}`,
        );
        spend = fitted;
      }
    }
    const lead = leadBuyer(token);
    const position = openPosition({
      mode: cfg.mode,
      mayhem: token.mayhem,
      sameSlotBuyers: token.sameSlotBuyers.size,
      leadSoldAtEntry: lead != null && token.sold.has(lead),
      safetyChecked: pending.safetyChecked,
      mint: token.mint,
      symbol: token.symbol,
      name: token.name,
      creator: token.creator,
      quoteMint: token.quoteMint,
      decimals: token.decimals,
      bondingCurve: token.bondingCurve,
      initialRealToken: token.initialRealToken,
      chain: token.reserves,
      spendable: spend,
      fee: feeOf(token),
      feeKnown: token.feeKnown,
      priorityFee: BigInt(cfg.priorityFeeLamports),
      signalPriceSol: pending.signalPriceSol,
      slot,
      now: Date.now(),
      uniqueBuyers: token.buyers.size,
      progressBps: token.progress,
      topHolderBps: pending.topHolderBps,
      source,
      confidence: pending.confidence,
      confidenceNotes: pending.confidenceNotes,
      upFromCreateBps: upFromCreateBps(token),
      consecutiveBuys: token.consecutiveBuys,
      sellToBuyBps: sellToBuyBps(token),
      buyQuoteLamports: token.buyQuote,
    });
    token.pending = null;
    if (!position) {
      reject(token, "quote_zero");
      return;
    }
    token.phase = "entered";
    position.peakPriceSol = spotPriceSol(position.shadow, position.decimals);
    const mark = openMark(position);
    const bps = pnlBps(mark, position.quoteSpent);
    position.mfeBps = bps;
    position.maeBps = Math.min(0, bps);
    positions.set(positionKey(position.mode, position.mint), position);
    journal.position(position);
    logDecision(
      position,
      "OPEN",
      `slip=${formatPctFromBps(position.entrySlippageBps)} slotBuyers=${position.sameSlotBuyers}`,
    );
  }

  async function maybeEnter(token: Tracked, slot: number): Promise<void> {
    if (stopping || token.phase !== "watch" || token.checking || token.pending) return;
    if (Date.now() < token.nextCheckAt) return;
    const decision = assessGate(gateInput(token), cfg);
    if (decision.action === "wait") return;
    if (decision.action === "reject") {
      reject(token, decision.reason);
      return;
    }
    const used = counts();
    const risk = entryAllowed({
      openPositions: used.open,
      pendingEntries: used.pending,
      maxPositions: cfg.maxPositions,
      dailyMarkLamports: dailyMark(Date.now()),
      dailyLossLamports: cfg.dailyLossLamports,
    });
    if (!risk.ok) {
      token.nextCheckAt = Date.now() + 15_000;
      return;
    }
    if (cfg.mode === "scalping") {
      const scored = scoreEntry({
        mayhem: token.mayhem,
        uniqueBuyers: token.buyers.size,
        upFromCreateBps: upFromCreateBps(token),
        consecutiveBuys: token.consecutiveBuys,
        buyQuote: token.buyQuote,
        sellQuote: token.sellQuote,
        sameSlotBuyers: token.sameSlotBuyers.size,
        topBuyerShareBps: topBuyerShareBps(token.buyVolume.values(), token.uncountedBuyVolume),
        progressBps: token.progress,
      });
      const want = sizeLamports(cfg.simSizeLamports, scored.confidence);
      const spend = fitSpend(token, want);
      if (spend == null) {
        reject(token, "round_trip");
        return;
      }
      if (spend !== want) {
        log(
          `SIZE ${token.symbol || token.mint} wanted ${formatSol(want)} SOL, curve fits ${formatSol(spend)} SOL conf=${scored.confidence} [${scored.notes}]`,
        );
      }
      token.phase = "pending";
      token.pending = {
        readySlot: slot + cfg.fillDelaySlots,
        signalPriceSol: spotPriceSol(token.reserves, token.decimals),
        scheduledAt: Date.now(),
        topHolderBps: 0,
        safetyChecked: false,
        spendLamports: spend,
        confidence: scored.confidence,
        confidenceNotes: scored.notes,
      };
      return;
    }
    token.checking = true;
    const inspection = await schedule(() =>
      inspectToken(connection, token.mint, token.bondingCurve, token.quoteMint),
    );
    token.checking = false;
    if (stopping || token.phase !== "watch" || !book.has(token.mint)) return;
    if (!inspection.ok) {
      if (inspection.permanent) reject(token, inspection.reason);
      else token.nextCheckAt = Date.now() + 15_000;
      return;
    }
    if (inspection.topHolderBps > cfg.maxTopHolderBps) {
      reject(token, "top_holder");
      return;
    }
    applyCurve(token, inspection.curve);
    token.decimals = inspection.decimals;
    const after = assessGate(gateInput(token), cfg);
    if (after.action === "reject") {
      reject(token, after.reason);
      return;
    }
    if (after.action === "wait") return;
    const round = simulateRoundTrip(
      token.reserves,
      cfg.simSizeLamports,
      feeOf(token),
      cfg.maxPriceImpactBps,
      cfg.maxRoundTripLossBps,
    );
    if (!round.ok) {
      reject(token, round.reason);
      return;
    }
    const again = counts();
    const riskAgain = entryAllowed({
      openPositions: again.open,
      pendingEntries: again.pending,
      maxPositions: cfg.maxPositions,
      dailyMarkLamports: dailyMark(Date.now()),
      dailyLossLamports: cfg.dailyLossLamports,
    });
    if (!riskAgain.ok) {
      token.nextCheckAt = Date.now() + 15_000;
      return;
    }
    token.phase = "pending";
    token.pending = {
      readySlot: slot + cfg.fillDelaySlots,
      signalPriceSol: spotPriceSol(token.reserves, token.decimals),
      scheduledAt: Date.now(),
      topHolderBps: inspection.topHolderBps,
      safetyChecked: true,
      spendLamports: cfg.simSizeLamports,
      confidence: 50,
      confidenceNotes: "fixed",
    };
  }

  function applyCurve(token: Tracked, curve: CurveAccount): void {
    token.reserves = curve.reserves;
    token.complete = curve.complete;
    token.mayhem = token.mayhem || curve.mayhem;
    if (curve.creator) token.creator = curve.creator;
    if (curve.quoteMint) token.quoteMint = curve.quoteMint;
    token.progress = progressBps(token.initialRealToken, curve.reserves.realToken);
    if (curve.creatorFeeBps != null && curve.creatorFeeBps > token.feeCreator && curve.creatorFeeBps < 1_000) {
      token.feeCreator = curve.creatorFeeBps;
    }
  }

  async function fetchCurve(bondingCurve: string, mint: string): Promise<CurveAccount | null> {
    try {
      const key = bondingCurve ? new PublicKey(bondingCurve) : bondingCurvePda(new PublicKey(mint));
      const info = await connection.getAccountInfo(key, "confirmed");
      if (!info) return null;
      return decodeBondingCurve(Buffer.from(info.data));
    } catch {
      return null;
    }
  }

  function unrelatedBuyers(token: Tracked): number {
    let count = 0;
    for (const buyer of token.buyers) if (buyer !== token.creator) count += 1;
    return count;
  }

  function netInflow(token: Tracked, windowMs: number, now: number): bigint {
    let net = 0n;
    for (const print of token.prints) {
      if (now - print.ts > windowMs) continue;
      if (print.user === token.creator) continue;
      net += print.buy ? print.quote : -print.quote;
    }
    return net;
  }

  function labQuote(token: Tracked, profile: LabProfile): { impactBps: number | null; sellReady: boolean; markBps: number | null } {
    const buy = quoteBuy(token.reserves, profile.orderLamports, feeOf(token));
    if (!buy) return { impactBps: null, sellReady: false, markBps: null };
    const sold = quoteSell(applyBuy(token.reserves, buy.net, buy.tokens), buy.tokens, feeOf(token));
    if (!sold) return { impactBps: buy.impactBps, sellReady: false, markBps: null };
    const pnl = sold.net - profile.orderLamports - 2n * BigInt(cfg.priorityFeeLamports);
    return { impactBps: buy.impactBps, sellReady: true, markBps: pnlBps(pnl, profile.orderLamports) };
  }

  function profileBusy(id: string): { open: number; pending: number } {
    let open = 0;
    let pending = 0;
    for (const position of positions.values()) if (position.status === "open" && position.mode === id) open += 1;
    for (const token of book.values()) {
      const slot = token.labs.get(id);
      if (slot?.phase === "pending") pending += 1;
    }
    return { open, pending };
  }

  function considerLab(token: Tracked, id: string, profile: LabProfile, chainSlot: number): void {
    const slot = token.labs.get(id);
    if (!slot || slot.phase !== "watch" || Date.now() < slot.nextCheckAt) return;
    const now = Date.now();
    const quote = labQuote(token, profile);
    const decision = decideLab(profile, {
      ageMs: now - token.seenAt,
      firstTradeAgeMs: token.firstTradeAt == null ? null : now - token.firstTradeAt,
      unrelatedBuyers: unrelatedBuyers(token),
      netInflow: profile.inflowWindowMs > 0 ? netInflow(token, profile.inflowWindowMs, now) : 1n,
      quoteIsSol: isSolQuote(token.quoteMint),
      complete: token.complete,
      devSold: token.creator !== "" && token.sold.has(token.creator),
      impactBps: quote.impactBps,
      sellReady: quote.sellReady,
      markBps: quote.markBps,
    });
    if (decision.action === "reject") {
      rejectLab(token, id, decision.reason);
      return;
    }
    if (decision.action === "wait") {
      const age =
        profile.ageFrom === "firstTrade"
          ? token.firstTradeAt == null
            ? now - token.seenAt
            : now - token.firstTradeAt
          : now - token.seenAt;
      if (age > profile.maxAgeMs + 1_000) rejectLab(token, id, "too_old");
      return;
    }
    const used = profileBusy(id);
    if (used.open + used.pending >= profile.maxPositions) return;
    if (profileMark(id) <= -profile.sessionLossLamports) return;
    slot.phase = "pending";
    slot.pending = {
      readySlot: chainSlot + cfg.fillDelaySlots,
      signalPriceSol: spotPriceSol(token.reserves, token.decimals),
      scheduledAt: now,
    };
  }

  function profileMark(id: string): bigint {
    let pnl = 0n;
    for (const position of positions.values()) {
      if (position.mode !== id) continue;
      if (position.status === "closed") pnl += walletPnl(position);
      else {
        const mark = openMark(position);
        if (mark < 0n) pnl += mark;
      }
    }
    return pnl;
  }

  function fillLab(token: Tracked, id: string, profile: LabProfile, source: FillSource, chainSlot: number): void {
    const slot = token.labs.get(id);
    const pending = slot?.pending;
    if (!slot || !pending || slot.phase !== "pending") return;
    const quote = labQuote(token, profile);
    if (quote.impactBps == null || !quote.sellReady || quote.impactBps > profile.maxImpactBps) {
      slot.phase = "watch";
      slot.pending = null;
      slot.nextCheckAt = Date.now() + 1_000;
      return;
    }
    if (quote.markBps != null && quote.markBps <= -profile.stopBps) {
      slot.phase = "watch";
      slot.pending = null;
      rejectLab(token, id, "fee_floor");
      return;
    }
    const used = profileBusy(id);
    if (used.open >= profile.maxPositions || profileMark(id) <= -profile.sessionLossLamports) {
      slot.phase = "watch";
      slot.pending = null;
      slot.nextCheckAt = Date.now() + 3_000;
      return;
    }
    const position = openPosition({
      mode: id,
      mayhem: token.mayhem,
      sameSlotBuyers: token.sameSlotBuyers.size,
      leadSoldAtEntry: false,
      safetyChecked: false,
      mint: token.mint,
      symbol: token.symbol,
      name: token.name,
      creator: token.creator,
      quoteMint: token.quoteMint,
      decimals: token.decimals,
      bondingCurve: token.bondingCurve,
      initialRealToken: token.initialRealToken,
      chain: token.reserves,
      spendable: profile.orderLamports,
      fee: feeOf(token),
      feeKnown: token.feeKnown,
      priorityFee: BigInt(cfg.priorityFeeLamports),
      signalPriceSol: pending.signalPriceSol,
      slot: chainSlot,
      now: Date.now(),
      uniqueBuyers: unrelatedBuyers(token),
      progressBps: token.progress,
      topHolderBps: 0,
      source,
      confidence: 50,
      confidenceNotes: profile.id,
      upFromCreateBps: upFromCreateBps(token),
      consecutiveBuys: token.consecutiveBuys,
      sellToBuyBps: sellToBuyBps(token),
      buyQuoteLamports: token.buyQuote,
    });
    slot.pending = null;
    if (!position) {
      slot.phase = "watch";
      rejectLab(token, id, "quote_zero");
      return;
    }
    slot.phase = "done";
    position.peakPriceSol = spotPriceSol(position.shadow, position.decimals);
    const mark = openMark(position);
    const bps = pnlBps(mark, position.quoteSpent);
    position.mfeBps = bps;
    position.maeBps = Math.min(0, bps);
    positions.set(positionKey(id, token.mint), position);
    journal.position(position);
    logDecision(position, "OPEN", `${profile.label} impact=${quote.impactBps}bps`);
  }

  function onCreate(event: CreateEvent, slot: number): void {
    stats.creates += 1;
    if (book.has(event.mint) || positionsFor(event.mint).length > 0) return;
    const token: Tracked = {
      mint: event.mint,
      name: event.name,
      symbol: event.symbol,
      creator: event.creator,
      quoteMint: event.quoteMint,
      bondingCurve: event.bondingCurve,
      seenAt: Date.now(),
      createdSlot: slot,
      initialRealToken: event.reserves.realToken,
      reserves: event.reserves,
      complete: false,
      mayhem: event.mayhem,
      feeProtocol: cfg.defaultProtocolFeeBps,
      feeCreator: cfg.defaultCreatorFeeBps,
      feeKnown: false,
      buyers: new Set(),
      buyVolume: new Map(),
      uncountedBuyVolume: 0n,
      sameSlotBuyers: new Set(),
      sold: new Set(),
      buyQuote: 0n,
      sellQuote: 0n,
      consecutiveBuys: 0,
      createPriceSol: spotPriceSol(event.reserves, 6),
      firstTradeAt: null,
      prints: [],
      scalpDone: false,
      labs: new Map(cfg.mode === "scalping" ? LAB_PROFILES.map((profile) => [profile.id, { phase: "watch", nextCheckAt: 0, pending: null }]) : []),
      progress: 0,
      phase: "watch",
      checking: false,
      filling: false,
      updatedDuringFill: false,
      nextCheckAt: 0,
      decimals: 6,
      pending: null,
    };
    book.set(token.mint, token);
    if (!isSolQuote(token.quoteMint)) {
      for (const profile of LAB_PROFILES) rejectLab(token, profile.id, "non_sol_quote");
      reject(token, "non_sol_quote");
      return;
    }
    if (token.mayhem && !cfg.allowMayhem) reject(token, "mayhem");
  }

  function onTrade(event: TradeEvent, slot: number): void {
    stats.trades += 1;
    const token = book.get(event.mint);
    if (!token) return;
    if (event.creator && token.creator === "") token.creator = event.creator;
    if (event.feeKnown) {
      const total = event.protocolFeeBps + event.creatorFeeBps;
      if (total > 0 && total <= 1_000) {
        token.feeProtocol = event.protocolFeeBps;
        token.feeCreator = event.creatorFeeBps;
        token.feeKnown = true;
      }
    }
    if (event.isBuy) {
      if (!token.buyers.has(event.user) && token.buyers.size < 2_000) token.buyers.add(event.user);
      if (token.buyVolume.has(event.user)) {
        token.buyVolume.set(event.user, (token.buyVolume.get(event.user) ?? 0n) + event.quoteAmount);
      } else if (token.buyVolume.size < 500) {
        token.buyVolume.set(event.user, event.quoteAmount);
      } else {
        token.uncountedBuyVolume += event.quoteAmount;
      }
      if (slot === token.createdSlot && event.user !== token.creator) token.sameSlotBuyers.add(event.user);
      token.buyQuote += event.quoteAmount;
      token.consecutiveBuys += 1;
    } else {
      token.sold.add(event.user);
      token.sellQuote += event.quoteAmount;
      token.consecutiveBuys = 0;
    }
    if (token.firstTradeAt == null) token.firstTradeAt = Date.now();
    token.prints.push({ ts: Date.now(), buy: event.isBuy, quote: event.quoteAmount, user: event.user });
    if (token.prints.length > 80) token.prints.splice(0, token.prints.length - 80);
    let shock = false;
    if (!event.isBuy && event.quoteAmount > 0n) {
      const pre = event.reserves.realQuote + event.quoteAmount;
      if (pre > 0n && Number((event.quoteAmount * 10_000n) / pre) >= cfg.emergencySellBps) shock = true;
    }
    token.reserves = event.reserves;
    token.progress = progressBps(token.initialRealToken, event.reserves.realToken);
    if (token.filling) token.updatedDuringFill = true;

    if (!token.scalpDone && (token.phase === "watch" || token.phase === "pending")) {
      const decision = assessGate(gateInput(token), cfg);
      if (decision.action === "reject") reject(token, decision.reason);
    }
    if (!token.scalpDone && token.pending && !token.filling && slot >= token.pending.readySlot) {
      fillEntry(token, "delayed_trade", slot);
    }
    for (const profile of LAB_PROFILES) {
      const labSlot = token.labs.get(profile.id);
      if (!labSlot) continue;
      if (labSlot.phase === "pending" && labSlot.pending && slot >= labSlot.pending.readySlot) {
        fillLab(token, profile.id, profile, "delayed_trade", slot);
      } else if (labSlot.phase === "watch") {
        considerLab(token, profile.id, profile, slot);
      }
    }
    for (const position of positionsFor(token.mint)) {
      if (position.status !== "open") continue;
      position.shadow = applyDelta(position.shadow, position.lastChain, token.reserves);
      position.lastChain = cloneReserves(token.reserves);
      evaluate(position, token, slot, position.mode === cfg.mode && shock, "delayed_trade");
    }
  }

  function onComplete(mint: string, slot: number): void {
    stats.completes += 1;
    const token = book.get(mint);
    if (token) {
      token.complete = true;
      if (!token.scalpDone && token.phase !== "entered") reject(token, "graduated");
      for (const profile of LAB_PROFILES) {
        const labSlot = token.labs.get(profile.id);
        if (labSlot && labSlot.phase !== "done") rejectLab(token, profile.id, "graduated");
      }
    }
    if (!token) return;
    for (const position of positionsFor(mint)) {
      if (position.status === "open") evaluate(position, token, slot, false, "delayed_trade");
    }
  }

  async function heartbeat(): Promise<void> {
    lastHeartbeat = Date.now();
    for (const token of [...book.values()]) {
      if (!token.scalpDone && token.phase === "watch") {
        const decision = assessGate(gateInput(token), cfg);
        if (decision.action === "reject") reject(token, decision.reason);
      }
      for (const profile of LAB_PROFILES) {
        const labSlot = token.labs.get(profile.id);
        if (labSlot?.phase === "watch") considerLab(token, profile.id, profile, lastSlot);
      }
    }
    const openByMint = new Map<string, Position[]>();
    for (const position of positions.values()) {
      if (position.status !== "open") continue;
      const group = openByMint.get(position.mint) ?? [];
      group.push(position);
      openByMint.set(position.mint, group);
    }
    for (const [mint, group] of openByMint) {
      const first = group[0];
      if (!first) continue;
      let token = book.get(mint);
      if (!token) {
        token = shellFromPosition(first);
        book.set(mint, token);
      }
      const fetched = await fetchCurve(first.bondingCurve, mint);
      let source: FillSource = "last_shadow";
      if (fetched && fetched.reserves.virtualToken > 0n && fetched.reserves.virtualQuote > 0n) {
        applyCurve(token, fetched);
        source = "account_poll";
      } else if (fetched?.complete) {
        token.complete = true;
      }
      for (const position of group) {
        if (source === "account_poll" && fetched) {
          position.shadow = applyDelta(position.shadow, position.lastChain, fetched.reserves);
          position.lastChain = cloneReserves(fetched.reserves);
        }
        evaluate(position, token, lastSlot, false, source);
        if (position.status === "open") journal.position(position);
      }
    }
    journal.heartbeat();
    journal.stats({ ...stats, tracked: book.size });
    publish();
    const report = buildReport({
      generatedAt: Date.now(),
      uptimeMs: uptimeMs(),
      sessionOpen: true,
      positions: [...positions.values()],
      skipCounts,
      stats,
      priorityFeeLamports: BigInt(cfg.priorityFeeLamports),
    });
    const halted = dailyMark(Date.now()) <= -cfg.dailyLossLamports;
    log(
      `sim uptime ${formatDuration(uptimeMs())} | closed ${report.closed} | open ${report.open} | realized ${formatSignedSol(report.realizedLamports)} SOL | unrealized ${formatSignedSol(report.unrealizedLamports)} SOL | skips ${report.skipTotal}${halted ? " | entries halted" : ""}`,
    );
  }

  async function tick(): Promise<void> {
    if (ticking || stopping) return;
    ticking = true;
    try {
      if (fs.existsSync(cfg.paths.kill)) {
        await stop("kill file");
        return;
      }
      const now = Date.now();
      for (const token of [...book.values()]) {
        if (!token.pending || token.filling) continue;
        if (now - token.pending.scheduledAt < cfg.fillTimeoutMs) continue;
        token.filling = true;
        token.updatedDuringFill = false;
        const fetched = await fetchCurve(token.bondingCurve, token.mint);
        if (!token.pending) {
          token.filling = false;
          continue;
        }
        if (!token.updatedDuringFill && fetched) applyCurve(token, fetched);
        token.filling = false;
        if (token.complete) {
          reject(token, "graduated");
          continue;
        }
        fillEntry(token, token.updatedDuringFill ? "delayed_trade" : "account_poll", lastSlot);
      }
      let entryBudget = cfg.mode === "scalping" ? 5 : 1;
      for (const token of [...book.values()]) {
        if (entryBudget <= 0) break;
        if (token.scalpDone || token.phase !== "watch" || token.checking || token.pending) continue;
        if (now < token.nextCheckAt) continue;
        const decision = assessGate(gateInput(token), cfg);
        if (decision.action === "reject") {
          reject(token, decision.reason);
          continue;
        }
        if (decision.action === "wait") {
          token.nextCheckAt =
            decision.reason === "too_young" ? token.seenAt + cfg.minAgeSec * 1000 : now + 5_000;
          continue;
        }
        entryBudget -= 1;
        void maybeEnter(token, lastSlot);
      }
      if (cfg.mode === "scalping") {
        for (const token of [...book.values()]) {
          for (const profile of LAB_PROFILES) {
            const labSlot = token.labs.get(profile.id);
            if (!labSlot) continue;
            if (labSlot.phase === "pending" && labSlot.pending && now - labSlot.pending.scheduledAt >= cfg.fillTimeoutMs) {
              fillLab(token, profile.id, profile, "last_shadow", lastSlot);
            } else if (labSlot.phase === "watch") {
              considerLab(token, profile.id, profile, lastSlot);
            }
          }
        }
      }
      if (now - lastHeartbeat >= 60_000) await heartbeat();
    } catch (error) {
      log(`Tick error: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      ticking = false;
    }
  }

  async function stop(reason: string): Promise<void> {
    if (stopping) return;
    stopping = true;
    log(`Stopping (${reason}). Flattening simulated positions. No transaction is sent.`);
    if (timer) clearInterval(timer);
    await watcher.stop();
    for (const position of positions.values()) {
      if (position.status !== "open") continue;
      const fetched = await fetchCurve(position.bondingCurve, position.mint);
      if (fetched && fetched.reserves.virtualToken > 0n && fetched.reserves.virtualQuote > 0n) {
        position.shadow = applyDelta(position.shadow, position.lastChain, fetched.reserves);
        position.lastChain = cloneReserves(fetched.reserves);
      }
      const sold = applySellFill(
        position,
        position.tokensRemaining,
        "shutdown",
        BigInt(cfg.priorityFeeLamports),
        "last_shadow",
        lastSlot,
        Date.now(),
      );
      if (!sold) forceClose(position, "shutdown", Date.now());
      journal.position(position);
      const pnl = walletPnl(position);
      log(`CLOSED ${position.symbol || position.mint} ${formatSignedSol(pnl)} SOL on shutdown`);
    }
    journal.sessionEnd();
    journal.stats({ ...stats, tracked: book.size });
    publish();
    await journal.flush();
    resolveStopped();
  }

  function shellFromPosition(position: Position): Tracked {
    return {
      mint: position.mint,
      name: position.name,
      symbol: position.symbol,
      creator: position.creator,
      quoteMint: position.quoteMint,
      bondingCurve: position.bondingCurve,
      seenAt: position.openedAt,
      createdSlot: 0,
      initialRealToken: position.initialRealToken,
      reserves: cloneReserves(position.lastChain),
      complete: false,
      mayhem: position.mayhem,
      feeProtocol: position.feeProtocolBps,
      feeCreator: position.feeCreatorBps,
      feeKnown: position.feeKnown,
      buyers: new Set(),
      buyVolume: new Map(),
      uncountedBuyVolume: 0n,
      sameSlotBuyers: new Set(),
      sold: new Set(),
      buyQuote: 0n,
      sellQuote: 0n,
      consecutiveBuys: 0,
      createPriceSol: 0,
      firstTradeAt: null,
      prints: [],
      scalpDone: true,
      labs: new Map(),
      progress: position.progressOutBps ?? position.progressInBps,
      phase: "entered",
      checking: false,
      filling: false,
      updatedDuringFill: false,
      nextCheckAt: 0,
      decimals: position.decimals,
      pending: null,
    };
  }

  const watcher = new PumpWatcher(cfg.rpcUrl, cfg.wsUrl, cfg.logSilenceMs, (logs, slot, signature) => {
    if (stopping || !rememberSignature(signature)) return;
    lastSlot = slot;
    const parsed = parseProgramLogs(logs);
    stats.unknown += parsed.unknown;
    stats.failed += parsed.failed;
    for (const disc of parsed.unknownDiscs) {
      if (seenDiscs.size >= 8) break;
      if (!seenDiscs.has(disc)) {
        seenDiscs.add(disc);
        log(`Unparsed Pump event discriminator ${disc}`);
      }
    }
    for (const event of parsed.events) {
      if (event.kind === "create") onCreate(event, slot);
      else if (event.kind === "trade") onTrade(event, slot);
      else onComplete(event.mint, slot);
    }
  });

  const timer = setInterval(() => {
    void tick();
  }, 1_000);

  log(
    cfg.mode === "scalping"
      ? "Paper books: Mine, Selective, Scalper, Launch. This process never sends a transaction."
      : `Simulation mode: ${cfg.mode}. This process never sends a transaction.`,
  );
  if (cfg.liveFlag) log("LIVE=true is ignored. Live sending is not implemented.");
  log(`Journal ${cfg.paths.journal}`);
  log(`Reports refresh every minute in ${cfg.paths.reportTxt}`);
  journal.sessionStart(cfg.mode, sessionStartedAt);
  void (async () => {
    await catchUp();
    if (!stopping) watcher.start();
  })();

  async function catchUp(): Promise<void> {
    for (const position of positions.values()) {
      if (stopping || position.status !== "open") continue;
      const token = shellFromPosition(position);
      book.set(position.mint, token);
      const fetched = await fetchCurve(position.bondingCurve, position.mint);
      if (stopping || position.status !== "open") continue;
      if (fetched && fetched.reserves.virtualToken > 0n && fetched.reserves.virtualQuote > 0n) {
        position.shadow = applyDelta(position.shadow, position.lastChain, fetched.reserves);
        position.lastChain = cloneReserves(fetched.reserves);
        applyCurve(token, fetched);
        journal.position(position);
      }
    }
    if (!stopping) publish();
  }

  return { stopped, stop };
}
