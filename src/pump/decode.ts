import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { Reserves } from "../types.js";

function anchorDisc(name: string): Buffer {
  return createHash("sha256").update(name).digest().subarray(0, 8);
}

export const BONDING_CURVE_DISC = anchorDisc("account:BondingCurve");
export const TRADE_EVENT_DISC = anchorDisc("event:TradeEvent");
export const CREATE_EVENT_DISC = anchorDisc("event:CreateEvent");
export const COMPLETE_EVENT_DISC = anchorDisc("event:CompleteEvent");
export const MIGRATION_EVENT_DISC = anchorDisc("event:CompletePumpAmmMigrationEvent");

class Reader {
  private offset = 0;

  constructor(private readonly buf: Buffer, offset = 0) {
    this.offset = offset;
  }

  remaining(): number {
    return this.buf.length - this.offset;
  }

  private need(size: number): void {
    if (this.offset + size > this.buf.length) throw new Error("short buffer");
  }

  u8(): number {
    this.need(1);
    const value = this.buf.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u16(): number {
    this.need(2);
    const value = this.buf.readUInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  u32(): number {
    this.need(4);
    const value = this.buf.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  u64(): bigint {
    this.need(8);
    const value = this.buf.readBigUInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  i64(): bigint {
    this.need(8);
    const value = this.buf.readBigInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  pubkey(): string {
    this.need(32);
    const key = new PublicKey(this.buf.subarray(this.offset, this.offset + 32));
    this.offset += 32;
    return key.toBase58();
  }

  string(): string {
    const length = this.u32();
    if (length > 2_000) throw new Error("string too long");
    this.need(length);
    const value = this.buf.subarray(this.offset, this.offset + length).toString("utf8");
    this.offset += length;
    return value;
  }
}

export interface CurveAccount {
  reserves: Reserves;
  complete: boolean;
  creator: string;
  mayhem: boolean;
  /** Empty when the account layout is older than the quote-mint field. */
  quoteMint: string | null;
  creatorFeeBps: number | null;
  discMatches: boolean;
}

export function decodeBondingCurve(data: Buffer): CurveAccount | null {
  if (data.length < 48) return null;
  const discMatches = data.subarray(0, 8).equals(BONDING_CURVE_DISC);
  const reader = new Reader(data, 8);
  try {
    const virtualToken = reader.u64();
    const virtualQuote = reader.u64();
    const realToken = reader.u64();
    const realQuote = reader.u64();
    reader.u64();
    if (virtualToken <= 0n || virtualQuote <= 0n) return null;
    let complete = false;
    let creator = "";
    let mayhem = false;
    let quoteMint: string | null = null;
    let creatorFeeBps: number | null = null;
    if (reader.remaining() >= 1) complete = reader.bool();
    if (reader.remaining() >= 32) creator = reader.pubkey();
    if (reader.remaining() >= 1) mayhem = reader.bool();
    if (reader.remaining() >= 1) reader.bool();
    if (reader.remaining() >= 32) quoteMint = reader.pubkey();
    if (reader.remaining() >= 8) creatorFeeBps = Number(reader.u64());
    return {
      reserves: { virtualToken, virtualQuote, realToken, realQuote },
      complete,
      creator,
      mayhem,
      quoteMint,
      creatorFeeBps,
      discMatches,
    };
  } catch {
    return null;
  }
}

export interface CreateEvent {
  kind: "create";
  name: string;
  symbol: string;
  mint: string;
  bondingCurve: string;
  user: string;
  creator: string;
  timestamp: number;
  reserves: Reserves;
  tokenProgram: string;
  mayhem: boolean;
  quoteMint: string;
}

export interface TradeEvent {
  kind: "trade";
  mint: string;
  isBuy: boolean;
  user: string;
  timestamp: number;
  quoteAmount: bigint;
  tokenAmount: bigint;
  reserves: Reserves;
  feeKnown: boolean;
  protocolFeeBps: number;
  creatorFeeBps: number;
  creator: string;
}

export interface CompleteEvent {
  kind: "complete";
  mint: string;
}

export type PumpEvent = CreateEvent | TradeEvent | CompleteEvent;

function cleanLabel(value: string): string {
  const trimmed = value.replace(/[\u0000-\u001f]/g, "").trim();
  return trimmed.slice(0, 64);
}

function parseCreate(buf: Buffer): CreateEvent | null {
  const reader = new Reader(buf, 8);
  try {
    const name = cleanLabel(reader.string());
    const symbol = cleanLabel(reader.string());
    reader.string();
    const mint = reader.pubkey();
    const bondingCurve = reader.pubkey();
    const user = reader.pubkey();
    const creator = reader.pubkey();
    const timestamp = Number(reader.i64());
    const virtualToken = reader.u64();
    const virtualSol = reader.u64();
    const realToken = reader.u64();
    reader.u64();
    let tokenProgram = "";
    let mayhem = false;
    let quoteMint = "";
    let virtualQuote = 0n;
    if (reader.remaining() >= 32) tokenProgram = reader.pubkey();
    if (reader.remaining() >= 1) mayhem = reader.bool();
    if (reader.remaining() >= 1) reader.bool();
    if (reader.remaining() >= 32) quoteMint = reader.pubkey();
    if (reader.remaining() >= 8) virtualQuote = reader.u64();
    const quote = virtualQuote > 0n ? virtualQuote : virtualSol;
    if (virtualToken <= 0n || quote <= 0n) return null;
    return {
      kind: "create",
      name,
      symbol,
      mint,
      bondingCurve,
      user,
      creator,
      timestamp,
      reserves: {
        virtualToken,
        virtualQuote: quote,
        realToken,
        realQuote: 0n,
      },
      tokenProgram,
      mayhem,
      quoteMint,
    };
  } catch {
    return null;
  }
}

function parseTradeTail(buf: Buffer, offset: number): { quoteAmount: bigint; virtualQuote: bigint; realQuote: bigint } | null {
  const reader = new Reader(buf, offset);
  try {
    reader.bool();
    reader.u64();
    reader.u64();
    reader.u64();
    reader.i64();
    reader.string();
    reader.bool();
    reader.u64();
    reader.u64();
    reader.u64();
    reader.u64();
    const count = reader.u32();
    if (count > 64) return null;
    for (let i = 0; i < count; i += 1) {
      reader.pubkey();
      reader.u16();
    }
    reader.pubkey();
    const quoteAmount = reader.u64();
    const virtualQuote = reader.u64();
    const realQuote = reader.u64();
    if (virtualQuote <= 0n) return null;
    return { quoteAmount, virtualQuote, realQuote };
  } catch {
    return null;
  }
}

function parseTrade(buf: Buffer): TradeEvent | null {
  const reader = new Reader(buf, 8);
  try {
    const mint = reader.pubkey();
    const solAmount = reader.u64();
    const tokenAmount = reader.u64();
    const isBuy = reader.bool();
    const user = reader.pubkey();
    const timestamp = Number(reader.i64());
    const virtualSol = reader.u64();
    const virtualToken = reader.u64();
    const realSol = reader.u64();
    const realToken = reader.u64();
    let feeKnown = false;
    let protocolFeeBps = 0;
    let creatorFeeBps = 0;
    let creator = "";
    if (reader.remaining() >= 48) {
      reader.pubkey();
      protocolFeeBps = Number(reader.u64());
      reader.u64();
      feeKnown = true;
    }
    if (reader.remaining() >= 48) {
      creator = reader.pubkey();
      creatorFeeBps = Number(reader.u64());
      reader.u64();
    }
    const tail = parseTradeTail(buf, reader.remaining() === 0 ? buf.length : buf.length - reader.remaining());
    const virtualQuote = tail?.virtualQuote ?? virtualSol;
    const realQuote = tail?.realQuote ?? realSol;
    const quoteAmount = tail && tail.quoteAmount > 0n ? tail.quoteAmount : solAmount;
    if (virtualToken <= 0n || virtualQuote <= 0n) return null;
    return {
      kind: "trade",
      mint,
      isBuy,
      user,
      timestamp,
      quoteAmount,
      tokenAmount,
      reserves: { virtualToken, virtualQuote, realToken, realQuote },
      feeKnown,
      protocolFeeBps,
      creatorFeeBps,
      creator,
    };
  } catch {
    return null;
  }
}

function parseComplete(buf: Buffer): CompleteEvent | null {
  const reader = new Reader(buf, 8);
  try {
    reader.pubkey();
    const mint = reader.pubkey();
    return { kind: "complete", mint };
  } catch {
    return null;
  }
}

function discHex(buf: Buffer): string {
  return buf.subarray(0, 8).toString("hex");
}

export interface ParsedLogs {
  events: PumpEvent[];
  unknown: number;
  failed: number;
  unknownDiscs: string[];
}

export function parseProgramLogs(logs: string[]): ParsedLogs {
  const events: PumpEvent[] = [];
  let unknown = 0;
  let failed = 0;
  const unknownDiscs: string[] = [];
  for (const line of logs) {
    const marker = "Program data: ";
    const at = line.indexOf(marker);
    if (at === -1) continue;
    const buf = Buffer.from(line.slice(at + marker.length).trim(), "base64");
    if (buf.length < 8) continue;
    const head = buf.subarray(0, 8);
    if (head.equals(CREATE_EVENT_DISC)) {
      const event = parseCreate(buf);
      if (event) events.push(event);
      else failed += 1;
    } else if (head.equals(TRADE_EVENT_DISC)) {
      const event = parseTrade(buf);
      if (event) events.push(event);
      else failed += 1;
    } else if (head.equals(COMPLETE_EVENT_DISC) || head.equals(MIGRATION_EVENT_DISC)) {
      const event = parseComplete(buf);
      if (event) events.push(event);
      else failed += 1;
    } else {
      unknown += 1;
      unknownDiscs.push(discHex(buf));
    }
  }
  return { events, unknown, failed, unknownDiscs };
}
