import assert from "node:assert/strict";
import test from "node:test";
import { BONDING_CURVE_DISC, CREATE_EVENT_DISC, TRADE_EVENT_DISC, decodeBondingCurve, parseProgramLogs } from "./decode.js";

function u64(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(value);
  return buf;
}

function i64(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64LE(value);
  return buf;
}

function text(value: string): Buffer {
  const body = Buffer.from(value);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(body.length);
  return Buffer.concat([len, body]);
}

function key(byte: number): Buffer {
  return Buffer.alloc(32, byte);
}

test("account and event discriminators are the anchor hashes", () => {
  assert.deepEqual([...BONDING_CURVE_DISC], [23, 183, 248, 55, 96, 216, 172, 96]);
  assert.deepEqual([...TRADE_EVENT_DISC], [189, 219, 127, 211, 78, 230, 97, 238]);
  assert.deepEqual([...CREATE_EVENT_DISC], [27, 114, 169, 77, 222, 235, 99, 118]);
});

test("decodes a bonding curve account", () => {
  const data = Buffer.concat([
    BONDING_CURVE_DISC,
    u64(1_000n),
    u64(2_000n),
    u64(800n),
    u64(50n),
    u64(1_000n),
    Buffer.from([0]),
  ]);
  const curve = decodeBondingCurve(data);
  assert.ok(curve);
  assert.equal(curve.discMatches, true);
  assert.equal(curve.reserves.virtualToken, 1_000n);
  assert.equal(curve.reserves.virtualQuote, 2_000n);
  assert.equal(curve.complete, false);
});

test("decodes a create event and a short trade event", () => {
  const create = Buffer.concat([
    CREATE_EVENT_DISC,
    text("Alpha"),
    text("ALP"),
    text("https://example.invalid/meta"),
    key(1),
    key(2),
    key(3),
    key(4),
    i64(1_700_000_000n),
    u64(1_073_000_000_000_000n),
    u64(30_000_000_000n),
    u64(793_100_000_000_000n),
    u64(1_000_000_000_000_000n),
  ]);
  const trade = Buffer.concat([
    TRADE_EVENT_DISC,
    key(1),
    u64(1_000_000n),
    u64(2_000_000n),
    Buffer.from([1]),
    key(9),
    i64(1_700_000_060n),
    u64(30_100_000_000n),
    u64(1_070_000_000_000_000n),
    u64(100_000_000n),
    u64(790_000_000_000_000n),
  ]);
  const parsed = parseProgramLogs([
    `Program data: ${create.toString("base64")}`,
    `Program data: ${trade.toString("base64")}`,
  ]);
  assert.equal(parsed.failed, 0);
  assert.equal(parsed.events.length, 2);
  const created = parsed.events[0];
  const traded = parsed.events[1];
  assert.equal(created.kind, "create");
  if (created.kind !== "create" || traded.kind !== "trade") return;
  assert.equal(created.name, "Alpha");
  assert.equal(created.symbol, "ALP");
  assert.equal(created.reserves.virtualQuote, 30_000_000_000n);
  assert.equal(traded.isBuy, true);
  assert.equal(traded.reserves.virtualQuote, 30_100_000_000n);
  assert.equal(traded.quoteAmount, 1_000_000n);
});
