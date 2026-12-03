export interface Reserves {
  virtualToken: bigint;
  virtualQuote: bigint;
  realToken: bigint;
  realQuote: bigint;
}

export interface FeeBps {
  protocol: number;
  creator: number;
}

export type FillSource = "delayed_trade" | "account_poll" | "last_shadow";

export interface Fill {
  side: "buy" | "sell";
  reason: string;
  ts: number;
  slot: number;
  tokenAmount: bigint;
  /** Wallet debit on a buy, wallet credit on a sell. Curve fees are already inside this number. */
  quoteWallet: bigint;
  curveFee: bigint;
  priorityFee: bigint;
  priceSol: number;
  progressBps: number;
  source: FillSource;
}

export interface Position {
  mode: string;
  mayhem: boolean;
  sameSlotBuyers: number;
  leadSoldAtEntry: boolean;
  /** False when scalping skipped the mint and holder account reads. */
  safetyChecked: boolean;
  mint: string;
  symbol: string;
  name: string;
  creator: string;
  quoteMint: string;
  decimals: number;
  openedAt: number;
  closedAt: number | null;
  status: "open" | "closed";
  quoteSpent: bigint;
  quoteReceived: bigint;
  curveFees: bigint;
  priorityFees: bigint;
  tokensBought: bigint;
  tokensRemaining: bigint;
  entryPriceSol: number;
  signalPriceSol: number;
  entrySlippageBps: number;
  mfeBps: number;
  maeBps: number;
  peakPriceSol: number;
  tp1Done: boolean;
  tp2Done: boolean;
  tp3Done: boolean;
  /** 0 = full size, 1 = first defensive clip done, 2 = second clip done. */
  defenseStage: number;
  /** 0–100. 50 spends the average size. */
  confidence: number;
  confidenceNotes: string;
  upFromCreateBps: number;
  consecutiveBuys: number;
  sellToBuyBps: number;
  buyQuoteLamports: bigint;
  exitReasons: string[];
  closeReason: string | null;
  fills: Fill[];
  shadow: Reserves;
  lastChain: Reserves;
  uniqueBuyersAtEntry: number;
  progressInBps: number;
  progressOutBps: number | null;
  feeProtocolBps: number;
  feeCreatorBps: number;
  feeKnown: boolean;
  topHolderBps: number;
  bondingCurve: string;
  initialRealToken: bigint;
}

export interface SkipRecord {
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

export interface RunStats {
  creates: number;
  trades: number;
  completes: number;
  unknown: number;
  failed: number;
  tracked: number;
}
