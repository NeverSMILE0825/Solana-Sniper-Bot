import { Connection, PublicKey } from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getExtensionTypes,
  getMint,
} from "@solana/spl-token";
import { bondingCurvePda, isSolQuote } from "../pump/constants.js";
import { decodeBondingCurve, type CurveAccount } from "../pump/decode.js";

const ALLOWED_EXTENSIONS = new Set<number>([ExtensionType.MetadataPointer, ExtensionType.TokenMetadata]);

export type Inspection =
  | {
      ok: true;
      decimals: number;
      tokenProgram: string;
      topHolderBps: number;
      curve: CurveAccount;
    }
  | { ok: false; permanent: boolean; reason: string };

function permanent(reason: string): Inspection {
  return { ok: false, permanent: true, reason };
}

function retry(): Inspection {
  return { ok: false, permanent: false, reason: "rpc_retry" };
}

export async function inspectToken(
  connection: Connection,
  mint: string,
  bondingCurve: string,
  knownQuoteMint: string,
): Promise<Inspection> {
  try {
    const mintKey = new PublicKey(mint);
    const curveKey = bondingCurve ? new PublicKey(bondingCurve) : bondingCurvePda(mintKey);
    const curveInfo = await connection.getAccountInfo(curveKey, "confirmed");
    if (!curveInfo) return retry();
    const curve = decodeBondingCurve(Buffer.from(curveInfo.data));
    if (!curve) return permanent("curve_unreadable");
    if (!curve.discMatches) return permanent("curve_layout");
    const quoteMint = curve.quoteMint ?? knownQuoteMint;
    if (!isSolQuote(quoteMint)) return permanent("non_sol_quote");
    if (curve.mayhem) return permanent("mayhem");
    if (curve.complete) return permanent("graduated");

    const mintInfo = await connection.getAccountInfo(mintKey, "confirmed");
    if (!mintInfo) return retry();
    const program = mintInfo.owner;
    if (!program.equals(TOKEN_PROGRAM_ID) && !program.equals(TOKEN_2022_PROGRAM_ID)) {
      return permanent("unknown_token_program");
    }
    const parsed = await getMint(connection, mintKey, "confirmed", program);
    if (!parsed.isInitialized) return permanent("mint_uninitialized");
    if (parsed.mintAuthority) return permanent("mint_authority");
    if (parsed.freezeAuthority) return permanent("freeze_authority");
    const extensions = parsed.tlvData.length > 0 ? getExtensionTypes(parsed.tlvData) : [];
    for (const extension of extensions) {
      if (extension === ExtensionType.Uninitialized) continue;
      if (!ALLOWED_EXTENSIONS.has(extension)) return permanent("token2022_extension");
    }

    const [curveAta] = PublicKey.findProgramAddressSync(
      [curveKey.toBuffer(), program.toBuffer(), mintKey.toBuffer()],
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );
    const largest = await connection.getTokenLargestAccounts(mintKey, "confirmed");
    let top = 0n;
    for (const account of largest.value) {
      if (account.address.equals(curveAta)) continue;
      const amount = BigInt(account.amount);
      if (amount > top) top = amount;
    }
    const topHolderBps = parsed.supply > 0n ? Number((top * 10_000n) / parsed.supply) : 10_000;
    return {
      ok: true,
      decimals: parsed.decimals,
      tokenProgram: program.toBase58(),
      topHolderBps,
      curve,
    };
  } catch {
    return retry();
  }
}
