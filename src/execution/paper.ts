import type { FeeBps, FillSource, Position, Reserves } from "../types.js";
import { cloneReserves } from "../config.js";
import { applyBuy, applySell, humanPrice, quoteBuy, quoteSell } from "../pump/curve.js";

export interface OpenArgs {
  mode: string;
  mayhem: boolean;
  sameSlotBuyers: number;
  leadSoldAtEntry: boolean;
  safetyChecked: boolean;
  mint: string;
  symbol: string;
  name: string;
  creator: string;
  quoteMint: string;
  decimals: number;
  bondingCurve: string;
  initialRealToken: bigint;
  chain: Reserves;
  spendable: bigint;
  fee: FeeBps;
  feeKnown: boolean;
  priorityFee: bigint;
  signalPriceSol: number;
  slot: number;
  now: number;
  uniqueBuyers: number;
  progressBps: number;
  topHolderBps: number;
  source: FillSource;
  confidence: number;
  confidenceNotes: string;
  upFromCreateBps: number;
  consecutiveBuys: number;
  sellToBuyBps: number;
  buyQuoteLamports: bigint;
}

export function openPosition(args: OpenArgs): Position | null {
  const buy = quoteBuy(args.chain, args.spendable, args.fee);
  if (!buy) return null;
  const entryPriceSol = humanPrice(args.spendable, buy.tokens, args.decimals);
  const slippageBps =
    args.signalPriceSol > 0 ? Math.round((entryPriceSol / args.signalPriceSol - 1) * 10_000) : 0;
  const position: Position = {
    mode: args.mode,
    mayhem: args.mayhem,
    sameSlotBuyers: args.sameSlotBuyers,
    leadSoldAtEntry: args.leadSoldAtEntry,
    safetyChecked: args.safetyChecked,
    mint: args.mint,
    symbol: args.symbol,
    name: args.name,
    creator: args.creator,
    quoteMint: args.quoteMint,
    decimals: args.decimals,
    openedAt: args.now,
    closedAt: null,
    status: "open",
    quoteSpent: args.spendable,
    quoteReceived: 0n,
    curveFees: buy.curveFee,
    priorityFees: args.priorityFee,
    tokensBought: buy.tokens,
    tokensRemaining: buy.tokens,
    entryPriceSol,
    signalPriceSol: args.signalPriceSol,
    entrySlippageBps: slippageBps,
    mfeBps: 0,
    maeBps: 0,
    peakPriceSol: 0,
    tp1Done: false,
    tp2Done: false,
    tp3Done: false,
    defenseStage: 0,
    confidence: args.confidence,
    confidenceNotes: args.confidenceNotes,
    upFromCreateBps: args.upFromCreateBps,
    consecutiveBuys: args.consecutiveBuys,
    sellToBuyBps: args.sellToBuyBps,
    buyQuoteLamports: args.buyQuoteLamports,
    exitReasons: [],
    closeReason: null,
    fills: [
      {
        side: "buy",
        reason: "entry",
        ts: args.now,
        slot: args.slot,
        tokenAmount: buy.tokens,
        quoteWallet: args.spendable,
        curveFee: buy.curveFee,
        priorityFee: args.priorityFee,
        priceSol: entryPriceSol,
        progressBps: args.progressBps,
        source: args.source,
      },
    ],
    shadow: applyBuy(args.chain, buy.net, buy.tokens),
    lastChain: cloneReserves(args.chain),
    uniqueBuyersAtEntry: args.uniqueBuyers,
    progressInBps: args.progressBps,
    progressOutBps: args.progressBps,
    feeProtocolBps: args.fee.protocol,
    feeCreatorBps: args.fee.creator,
    feeKnown: args.feeKnown,
    topHolderBps: args.topHolderBps,
    bondingCurve: args.bondingCurve,
    initialRealToken: args.initialRealToken,
  };
  return position;
}

export function sellQuantity(tokensBought: bigint, tokensRemaining: bigint, originalBps: number): bigint {
  const want = (tokensBought * BigInt(originalBps)) / 10_000n;
  if (want <= 0n) return 0n;
  return want < tokensRemaining ? want : tokensRemaining;
}

export function applySellFill(
  position: Position,
  quantity: bigint,
  reason: string,
  priorityFee: bigint,
  source: FillSource,
  slot: number,
  now: number,
): boolean {
  if (quantity <= 0n || quantity > position.tokensRemaining) return false;
  const fee = { protocol: position.feeProtocolBps, creator: position.feeCreatorBps };
  const sold = quoteSell(position.shadow, quantity, fee);
  if (!sold) return false;
  const priceSol = humanPrice(sold.net, quantity, position.decimals);
  position.tokensRemaining -= quantity;
  position.quoteReceived += sold.net;
  position.curveFees += sold.curveFee;
  position.priorityFees += priorityFee;
  position.shadow = applySell(position.shadow, sold.gross, quantity);
  position.exitReasons.push(reason);
  if (reason === "tp1") position.tp1Done = true;
  if (reason === "tp2") position.tp2Done = true;
  if (reason === "tp3") position.tp3Done = true;
  if (reason === "scratch" || reason === "shock_cut" || reason === "lead_cut" || reason === "dev_cut") {
    position.defenseStage = Math.max(position.defenseStage, 1);
  }
  if (reason === "stop_scale") position.defenseStage = Math.max(position.defenseStage, 2);
  position.fills.push({
    side: "sell",
    reason,
    ts: now,
    slot,
    tokenAmount: quantity,
    quoteWallet: sold.net,
    curveFee: sold.curveFee,
    priorityFee,
    priceSol,
    progressBps: position.progressOutBps ?? position.progressInBps,
    source,
  });
  if (position.tokensRemaining === 0n) {
    position.status = "closed";
    position.closedAt = now;
    position.closeReason = reason;
  }
  return true;
}

export function forceClose(position: Position, reason: string, now: number): void {
  position.tokensRemaining = 0n;
  position.status = "closed";
  position.closedAt = now;
  position.closeReason = reason;
  position.exitReasons.push(reason);
}
