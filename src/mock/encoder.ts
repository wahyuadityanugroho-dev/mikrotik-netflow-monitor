import type { RawFlow } from '../shared/types';

const ip4 = (s: string): Buffer => Buffer.from(s.split('.').map(Number));

function int(value: number, size: 1 | 2 | 4 | 8): Buffer {
  const b = Buffer.alloc(size);
  if (size === 8) b.writeBigUInt64BE(BigInt(Math.round(value)));
  else b.writeUIntBE(Math.min(Math.round(value), 2 ** (size * 8) - 1), 0, size);
  return b;
}

/** Waktu acuan "router": uptime dalam ms dan jam dinding pengiriman. */
export interface Clock { uptimeMs: number; nowMs: number }

export const MAX_RECORDS = { v5: 30, v9: 24, ipfix: 20 } as const;

const times = (f: RawFlow, end: number) => ({ last: end - f.ageMs, first: end - f.ageMs - f.durationMs });

export function encodeV5(flows: RawFlow[], clock: Clock, seq: number): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt16BE(5, 0);
  head.writeUInt16BE(flows.length, 2);
  head.writeUInt32BE(clock.uptimeMs, 4);
  head.writeUInt32BE(Math.floor(clock.nowMs / 1000), 8);
  head.writeUInt32BE((clock.nowMs % 1000) * 1_000_000, 12);
  head.writeUInt32BE(seq >>> 0, 16);
  return Buffer.concat([head, ...flows.map((f) => {
    const t = times(f, clock.uptimeMs);
    return Buffer.concat([
      ip4(f.srcIp), ip4(f.dstIp), Buffer.alloc(4), int(f.inputIf, 2), int(f.outputIf, 2),
      int(f.packets, 4), int(f.bytes, 4), int(t.first, 4), int(t.last, 4), int(f.srcPort, 2), int(f.dstPort, 2),
      Buffer.from([0, f.tcpFlags, f.protocol, f.tos]), Buffer.alloc(8),
    ]);
  })]);
}

type Column = [id: number, size: 1 | 2 | 4 | 8, get: (f: RawFlow, end: number) => number | Buffer];

const COMMON: Column[] = [
  [8, 4, (f) => ip4(f.srcIp)], [12, 4, (f) => ip4(f.dstIp)], [4, 1, (f) => f.protocol], [5, 1, (f) => f.tos],
  [6, 1, (f) => f.tcpFlags], [7, 2, (f) => f.srcPort], [11, 2, (f) => f.dstPort], [10, 4, (f) => f.inputIf], [14, 4, (f) => f.outputIf],
];
const V9: Column[] = [
  ...COMMON, [2, 4, (f) => f.packets], [1, 4, (f) => f.bytes],
  [22, 4, (f, end) => times(f, end).first], [21, 4, (f, end) => times(f, end).last],
];
const IPFIX: Column[] = [
  ...COMMON, [2, 8, (f) => f.packets], [1, 8, (f) => f.bytes],
  [152, 8, (f, end) => times(f, end).first], [153, 8, (f, end) => times(f, end).last],
];

function set(id: number, body: Buffer): Buffer {
  const pad = (4 - (body.length % 4)) % 4;
  return Buffer.concat([int(id, 2), int(4 + body.length + pad, 2), body, Buffer.alloc(pad)]);
}
const templateSet = (id: number, cols: Column[]): Buffer =>
  set(id, Buffer.concat([int(256, 2), int(cols.length, 2), ...cols.flatMap(([fid, size]) => [int(fid, 2), int(size, 2)])]));
const dataSet = (cols: Column[], flows: RawFlow[], end: number): Buffer =>
  set(256, Buffer.concat(flows.flatMap((f) => cols.map(([, size, get]) => {
    const v = get(f, end);
    return typeof v === 'number' ? int(v, size) : v;
  }))));

export function encodeV9(flows: RawFlow[], clock: Clock, seq: number, withTemplate: boolean): Buffer {
  const head = Buffer.alloc(20);
  head.writeUInt16BE(9, 0);
  head.writeUInt16BE(flows.length + (withTemplate ? 1 : 0), 2);
  head.writeUInt32BE(clock.uptimeMs, 4);
  head.writeUInt32BE(Math.floor(clock.nowMs / 1000), 8);
  head.writeUInt32BE(seq >>> 0, 12);
  return Buffer.concat([head, ...(withTemplate ? [templateSet(0, V9)] : []), dataSet(V9, flows, clock.uptimeMs)]);
}

export function encodeIpfix(flows: RawFlow[], clock: Clock, seq: number, withTemplate: boolean): Buffer {
  const body = Buffer.concat([...(withTemplate ? [templateSet(2, IPFIX)] : []), dataSet(IPFIX, flows, clock.nowMs)]);
  const head = Buffer.alloc(16);
  head.writeUInt16BE(10, 0);
  head.writeUInt16BE(16 + body.length, 2);
  head.writeUInt32BE(Math.floor(clock.nowMs / 1000), 4);
  head.writeUInt32BE(seq >>> 0, 8);
  return Buffer.concat([head, body]);
}
