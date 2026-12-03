import type { FeeBps, Reserves } from "../types.js";

/**
 * Buy quote from the pump.fun IDL `buyExactSolIn` docs.
 * Fees come out of the spend first. Token output uses a 1 lamport buffer.
 * Sell quote is the constant-product inverse; fees come out of the SOL leaving the curve.
 * Default fee is the bonding-curve schedule published 30 Nov 2026: 0.95% protocol + 0.30% creator.
 */
export interface BuyQuote {
  tokens: bigint;
  /** Lamports that enter the curve, after the fee. */
  net: bigint;
  curveFee: bigint;
  impactBps: number;
}

export interface SellQuote {
  /** Lamports that leave the curve, before the fee. */
  gross: bigint;
  /** Lamports credited to the wallet. */
  net: bigint;
  curveFee: bigint;
}

export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("ceilDiv denominator");
  return (numerator + denominator - 1n) / denominator;
}

export function quoteBuy(reserves: Reserves, spendable: bigint, fee: FeeBps): BuyQuote | null {
  if (spendable <= 1n || reserves.virtualToken <= 1n || reserves.virtualQuote <= 0n) return null;
  const totalBps = BigInt(fee.protocol + fee.creator);
  if (totalBps < 0n || totalBps >= 10_000n) return null;
  let net = (spendable * 10_000n) / (10_000n + totalBps);
  const protocolFee = ceilDiv(net * BigInt(fee.protocol), 10_000n);
  const creatorFee = ceilDiv(net * BigInt(fee.creator), 10_000n);
  const fees = protocolFee + creatorFee;
  if (net + fees > spendable) net -= net + fees - spendable;
  if (net <= 1n) return null;
  const solIn = net - 1n;
  const tokens = (solIn * reserves.virtualToken) / (reserves.virtualQuote + solIn);
  if (tokens <= 0n || tokens >= reserves.virtualToken) return null;
  if (reserves.realToken > 0n && tokens > reserves.realToken) return null;
  return {
    tokens,
    net,
    curveFee: spendable - net,
    impactBps: buyImpactBps(reserves, net, tokens),
  };
}

export function quoteSell(reserves: Reserves, tokens: bigint, fee: FeeBps): SellQuote | null {
  if (tokens <= 0n || reserves.virtualToken <= 0n || reserves.virtualQuote <= 0n) return null;
  const gross = (tokens * reserves.virtualQuote) / (reserves.virtualToken + tokens);
  if (gross <= 0n) return null;
  const protocolFee = ceilDiv(gross * BigInt(fee.protocol), 10_000n);
  const creatorFee = ceilDiv(gross * BigInt(fee.creator), 10_000n);
  const curveFee = protocolFee + creatorFee;
  if (curveFee >= gross) return null;
  return { gross, net: gross - curveFee, curveFee };
}

export function buyImpactBps(reserves: Reserves, net: bigint, tokens: bigint): number {
  if (tokens <= 0n || reserves.virtualToken <= 0n || reserves.virtualQuote <= 0n || net <= 0n) {
    return 10_000;
  }
  const exec = Number(net) / Number(tokens);
  const spot = Number(reserves.virtualQuote) / Number(reserves.virtualToken);
  if (spot <= 0) return 10_000;
  return Math.round((exec / spot - 1) * 10_000);
}

export function applyBuy(reserves: Reserves, net: bigint, tokens: bigint): Reserves {
  return {
    virtualQuote: reserves.virtualQuote + net,
    realQuote: reserves.realQuote + net,
    virtualToken: reserves.virtualToken - tokens,
    realToken: reserves.realToken > tokens ? reserves.realToken - tokens : 0n,
  };
}

export function applySell(reserves: Reserves, gross: bigint, tokens: bigint): Reserves {
  return {
    virtualQuote: reserves.virtualQuote > gross ? reserves.virtualQuote - gross : 0n,
    realQuote: reserves.realQuote > gross ? reserves.realQuote - gross : 0n,
    virtualToken: reserves.virtualToken + tokens,
    realToken: reserves.realToken + tokens,
  };
}

export function applyDelta(shadow: Reserves, before: Reserves, after: Reserves): Reserves {
  const moved = (base: bigint, from: bigint, to: bigint): bigint => {
    const next = base + (to - from);
    return next < 0n ? 0n : next;
  };
  return {
    virtualToken: moved(shadow.virtualToken, before.virtualToken, after.virtualToken),
    virtualQuote: moved(shadow.virtualQuote, before.virtualQuote, after.virtualQuote),
    realToken: moved(shadow.realToken, before.realToken, after.realToken),
    realQuote: moved(shadow.realQuote, before.realQuote, after.realQuote),
  };
}

export function progressBps(initialRealToken: bigint, realToken: bigint): number {
  if (initialRealToken <= 0n || realToken >= initialRealToken) return 0;
  return Number(((initialRealToken - realToken) * 10_000n) / initialRealToken);
}

export function spotPriceSol(reserves: Reserves, decimals: number): number {
  if (reserves.virtualToken <= 0n || reserves.virtualQuote <= 0n) return 0;
  const scale = 10 ** decimals;
  return (Number(reserves.virtualQuote) / Number(reserves.virtualToken)) * scale / 1e9;
}

export function humanPrice(quoteLamports: bigint, tokenRaw: bigint, decimals: number): number {
  if (tokenRaw <= 0n) return 0;
  return (Number(quoteLamports) / Number(tokenRaw)) * 10 ** decimals / 1e9;
}

export interface RoundTrip {
  ok: true;
  buy: BuyQuote;
  sell: SellQuote;
  lossBps: number;
}

export interface RoundTripReject {
  ok: false;
  reason: "quote_zero" | "price_impact" | "round_trip";
  impactBps: number;
  lossBps: number;
}

/** Economic honeypot check: buy, then sell the same tokens, on the current curve. */
export function simulateRoundTrip(
  reserves: Reserves,
  spendable: bigint,
  fee: FeeBps,
  maxImpactBps: number,
  maxLossBps: number,
): RoundTrip | RoundTripReject {
  const buy = quoteBuy(reserves, spendable, fee);
  if (!buy) return { ok: false, reason: "quote_zero", impactBps: 10_000, lossBps: 10_000 };
  const after = applyBuy(reserves, buy.net, buy.tokens);
  const sell = quoteSell(after, buy.tokens, fee);
  if (!sell) return { ok: false, reason: "quote_zero", impactBps: buy.impactBps, lossBps: 10_000 };
  const lossBps = Number(((spendable - sell.net) * 10_000n) / spendable);
  if (buy.impactBps > maxImpactBps) {
    return { ok: false, reason: "price_impact", impactBps: buy.impactBps, lossBps };
  }
  if (lossBps > maxLossBps) {
    return { ok: false, reason: "round_trip", impactBps: buy.impactBps, lossBps };
  }
  return { ok: true, buy, sell, lossBps };
}
