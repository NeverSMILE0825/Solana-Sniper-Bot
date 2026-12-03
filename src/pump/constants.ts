import { PublicKey } from "@solana/web3.js";

/** Pump.fun program. Confirmed against pump-public-docs, December 2026. */
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const DEFAULT_PUBKEY = "11111111111111111111111111111111";

export const BONDING_CURVE_SEED = Buffer.from("bonding-curve");

export function isSolQuote(quoteMint: string): boolean {
  return quoteMint === "" || quoteMint === WSOL_MINT || quoteMint === DEFAULT_PUBKEY;
}

export function bondingCurvePda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([BONDING_CURVE_SEED, mint.toBuffer()], PUMP_PROGRAM_ID)[0];
}
