export interface SizeInput {
  mayhem: boolean;
  uniqueBuyers: number;
  upFromCreateBps: number;
  consecutiveBuys: number;
  buyQuote: bigint;
  sellQuote: bigint;
  sameSlotBuyers: number;
  topBuyerShareBps: number;
  progressBps: number;
}

export interface SizeDecision {
  confidence: number;
  notes: string;
}

/**
 * Score a coin that already passed the scalp gates.
 * 50 is the average spend. The weights come from the clean 0.1 SOL session:
 * mayhem and thicker buyer counts won more often; a thin normal coin did not.
 */
export function scoreEntry(input: SizeInput): SizeDecision {
  let score = 50;
  const notes: string[] = ["base+50"];
  const add = (points: number, label: string) => {
    score += points;
    notes.push(`${label}${points >= 0 ? "+" : ""}${points}`);
  };
  if (input.mayhem) add(12, "mayhem");
  else add(-6, "normal");
  if (input.uniqueBuyers >= 7) add(10, "buyers");
  else if (input.uniqueBuyers >= 5) add(4, "buyers");
  else add(-8, "buyers");
  if (input.upFromCreateBps >= 600 && input.upFromCreateBps <= 1_200) add(8, "up");
  else if (input.upFromCreateBps >= 300 && input.upFromCreateBps < 600) add(3, "up");
  else if (input.upFromCreateBps > 1_500) add(-4, "up");
  if (input.consecutiveBuys >= 4) add(6, "streak");
  else if (input.consecutiveBuys >= 3) add(2, "streak");
  const flow = input.buyQuote > 0n ? Number((input.sellQuote * 10_000n) / input.buyQuote) : 10_000;
  if (flow <= 2_000) add(6, "flow");
  else if (flow >= 3_500) add(-6, "flow");
  if (input.buyQuote >= 1_500_000_000n) add(6, "depth");
  else if (input.buyQuote >= 800_000_000n) add(2, "depth");
  if (input.sameSlotBuyers >= 1) add(-8, "bundle");
  if (input.topBuyerShareBps > 4_500) add(-6, "whale");
  if (input.progressBps >= 500 && input.progressBps <= 1_200) add(4, "curve");
  return {
    confidence: Math.max(0, Math.min(100, score)),
    notes: notes.join(" "),
  };
}

/** Confidence 50 spends the anchor. 100 spends double. The floor is 40% of the anchor. */
export function sizeLamports(anchorLamports: bigint, confidence: number): bigint {
  const min = (anchorLamports * 2n) / 5n;
  const max = anchorLamports * 2n;
  let size = (anchorLamports * BigInt(Math.max(0, Math.min(100, confidence)))) / 50n;
  if (size < min) size = min;
  if (size > max) size = max;
  return size;
}
