import { formatIp } from '../shared/ip';
import type { FlowVersion, RawFlow } from '../shared/types';

export class ParseError extends Error {}

export interface ParsedPacket {
  version: FlowVersion;
  flows: RawFlow[];
  /** Data set yang dilewati karena template-nya belum diterima. */
  missingTemplate: number;
}

interface Field { id: number; length: number; enterprise: boolean }
interface Template { fields: Field[]; options: boolean; minLength: number }

const VARIABLE = 0xffff;
const MAX_TEMPLATES = 10_000;
const MAX_AGE_MS = 3_600_000;
const MAX_U32 = 0xffffffff;

/** NetFlow v5, NetFlow v9, dan IPFIX. Menyimpan cache template per exporter. */
export class FlowParser {
  private templates = new Map<string, Template>();

  parse(buf: Buffer, exporter: string): ParsedPacket {
    if (buf.length < 16) throw new ParseError('paket terlalu pendek');
    switch (buf.readUInt16BE(0)) {
      case 5: return this.parseV5(buf);
      case 9: return this.parseV9(buf, exporter);
      case 10: return this.parseIpfix(buf, exporter);
      default: throw new ParseError(`versi ${buf.readUInt16BE(0)} tidak didukung`);
    }
  }

  private parseV5(buf: Buffer): ParsedPacket {
    const count = buf.readUInt16BE(2);
    if (count < 1 || count > 30 || buf.length < 24 + count * 48) throw new ParseError('v5: panjang tidak sesuai jumlah record');
    const uptime = buf.readUInt32BE(4);
    const flows: RawFlow[] = [];
    for (let i = 0; i < count; i++) {
      const o = 24 + i * 48;
      const first = buf.readUInt32BE(o + 24), last = buf.readUInt32BE(o + 28);
      push(flows, {
        srcIp: ipv4(buf, o),
        dstIp: ipv4(buf, o + 4),
        inputIf: buf.readUInt16BE(o + 12),
        outputIf: buf.readUInt16BE(o + 14),
        packets: buf.readUInt32BE(o + 16),
        bytes: buf.readUInt32BE(o + 20),
        srcPort: buf.readUInt16BE(o + 32),
        dstPort: buf.readUInt16BE(o + 34),
        tcpFlags: buf[o + 37]!,
        protocol: buf[o + 38]!,
        tos: buf[o + 39]!,
        ageMs: clampAge(uptimeDiff(uptime, last)),
        durationMs: uptimeDiff(last, first),
      });
    }
    return { version: 'v5', flows, missingTemplate: 0 };
  }

  private parseV9(buf: Buffer, exporter: string): ParsedPacket {
    if (buf.length < 20) throw new ParseError('v9: header terpotong');
    const uptime = buf.readUInt32BE(4);
    const scope = `${exporter}|9|${buf.readUInt32BE(16)}`;
    return this.walkSets('v9', buf, 20, buf.length, scope, (t) => ({
      ageMs: t.last === undefined ? 0 : clampAge(uptimeDiff(uptime, t.last)),
      durationMs: t.last === undefined || t.first === undefined ? 0 : uptimeDiff(t.last, t.first),
    }));
  }

  private parseIpfix(buf: Buffer, exporter: string): ParsedPacket {
    const length = buf.readUInt16BE(2);
    if (length < 16 || length > buf.length) throw new ParseError('ipfix: panjang pesan tidak valid');
    const exportMs = buf.readUInt32BE(4) * 1000;
    const scope = `${exporter}|10|${buf.readUInt32BE(12)}`;
    return this.walkSets('ipfix', buf, 16, length, scope, (t) => {
      const base = t.sysInitMs;
      const end = t.endMs ?? (base !== undefined && t.last !== undefined ? base + t.last : undefined);
      const start = t.startMs ?? (base !== undefined && t.first !== undefined ? base + t.first : undefined);
      let durationMs = end !== undefined && start !== undefined ? end - start : 0;
      if (end === undefined && t.last !== undefined && t.first !== undefined) durationMs = uptimeDiff(t.last, t.first);
      return { ageMs: end === undefined ? 0 : clampAge(exportMs - end), durationMs: clampDuration(durationMs) };
    });
  }

  private walkSets(
    version: 'v9' | 'ipfix', buf: Buffer, start: number, end: number, scope: string,
    resolveTime: (t: Times) => { ageMs: number; durationMs: number },
  ): ParsedPacket {
    const flows: RawFlow[] = [];
    let missingTemplate = 0;
    let o = start;
    while (o + 4 <= end) {
      const id = buf.readUInt16BE(o), len = buf.readUInt16BE(o + 2);
      if (len < 4 || o + len > end) throw new ParseError(`${version}: panjang set tidak valid`);
      const from = o + 4, to = o + len;
      const ipfix = version === 'ipfix';
      if (id === (ipfix ? 2 : 0)) this.readTemplates(buf, from, to, scope, ipfix);
      else if (id === (ipfix ? 3 : 1)) this.readOptionsTemplates(buf, from, to, scope, ipfix);
      else if (id >= 256) {
        const tpl = this.templates.get(`${scope}|${id}`);
        if (!tpl) missingTemplate++;
        else if (!tpl.options) readRecords(buf, from, to, tpl, resolveTime, flows);
      }
      o = to;
    }
    return { version, flows, missingTemplate };
  }

  private readTemplates(buf: Buffer, o: number, to: number, scope: string, ipfix: boolean): void {
    while (o + 4 <= to) {
      const id = buf.readUInt16BE(o), count = buf.readUInt16BE(o + 2);
      if (id < 256) return; // padding
      o += 4;
      if (count === 0) { this.templates.delete(`${scope}|${id}`); continue; }
      const r = readFields(buf, o, to, count, ipfix);
      this.store(`${scope}|${id}`, r.fields, false);
      o = r.next;
    }
  }

  private readOptionsTemplates(buf: Buffer, o: number, to: number, scope: string, ipfix: boolean): void {
    while (o + 6 <= to) {
      const id = buf.readUInt16BE(o);
      if (id < 256) return;
      // v9 menyatakan ukuran dalam byte, IPFIX dalam jumlah field.
      const count = ipfix ? buf.readUInt16BE(o + 2) : (buf.readUInt16BE(o + 2) + buf.readUInt16BE(o + 4)) / 4;
      const r = readFields(buf, o + 6, to, count, ipfix);
      this.store(`${scope}|${id}`, r.fields, true);
      o = r.next;
    }
  }

  private store(key: string, fields: Field[], options: boolean): void {
    const minLength = fields.reduce((n, f) => n + (f.length === VARIABLE ? 1 : f.length), 0);
    if (minLength === 0) throw new ParseError('template tanpa panjang');
    if (!this.templates.has(key) && this.templates.size >= MAX_TEMPLATES) throw new ParseError('cache template penuh');
    this.templates.set(key, { fields, options, minLength });
  }
}

interface Times { first?: number; last?: number; startMs?: number; endMs?: number; sysInitMs?: number }

function readFields(buf: Buffer, o: number, to: number, count: number, ipfix: boolean) {
  const fields: Field[] = [];
  for (let i = 0; i < count; i++) {
    if (o + 4 > to) throw new ParseError('template terpotong');
    const raw = buf.readUInt16BE(o), length = buf.readUInt16BE(o + 2);
    o += 4;
    const enterprise = ipfix && (raw & 0x8000) !== 0;
    if (enterprise) {
      if (o + 4 > to) throw new ParseError('template terpotong');
      o += 4;
    }
    fields.push({ id: enterprise ? raw & 0x7fff : raw, length, enterprise });
  }
  return { fields, next: o };
}

function readRecords(
  buf: Buffer, o: number, to: number, tpl: Template,
  resolveTime: (t: Times) => { ageMs: number; durationMs: number }, out: RawFlow[],
): void {
  while (o + tpl.minLength <= to) {
    const f = {
      srcIp: '', dstIp: '', srcPort: 0, dstPort: 0, protocol: 0, tcpFlags: 0, tos: 0,
      inputIf: 0, outputIf: 0, bytes: 0, packets: 0,
    };
    const t: Times = {};
    for (const field of tpl.fields) {
      let len = field.length;
      if (len === VARIABLE) {
        if (o >= to) throw new ParseError('record terpotong');
        len = buf[o++]!;
        if (len === 255) {
          if (o + 2 > to) throw new ParseError('record terpotong');
          len = buf.readUInt16BE(o);
          o += 2;
        }
      }
      if (o + len > to) throw new ParseError('record terpotong');
      if (!field.enterprise) {
        switch (field.id) {
          case 1: f.bytes = uint(buf, o, len); break;
          case 2: f.packets = uint(buf, o, len); break;
          case 4: f.protocol = uint(buf, o, len) & 0xff; break;
          case 5: f.tos = uint(buf, o, len) & 0xff; break;
          case 6: f.tcpFlags = uint(buf, o, len) % 256; break;
          case 7: f.srcPort = uint(buf, o, len); break;
          case 8: if (len === 4) f.srcIp = ipv4(buf, o); break;
          case 10: f.inputIf = uint(buf, o, len); break;
          case 11: f.dstPort = uint(buf, o, len); break;
          case 12: if (len === 4) f.dstIp = ipv4(buf, o); break;
          case 14: f.outputIf = uint(buf, o, len); break;
          case 21: t.last = uint(buf, o, len); break;
          case 22: t.first = uint(buf, o, len); break;
          // Record IPv4 dapat membawa field IPv6 kosong; jangan menimpa alamat v4.
          case 27: if (len === 16 && !f.srcIp) f.srcIp = formatIp(buf.subarray(o, o + 16)); break;
          case 28: if (len === 16 && !f.dstIp) f.dstIp = formatIp(buf.subarray(o, o + 16)); break;
          case 150: t.startMs = uint(buf, o, len) * 1000; break;
          case 151: t.endMs = uint(buf, o, len) * 1000; break;
          case 152: t.startMs = uint(buf, o, len); break;
          case 153: t.endMs = uint(buf, o, len); break;
          case 160: t.sysInitMs = uint(buf, o, len); break;
        }
      }
      o += len;
    }
    push(out, { ...f, ...resolveTime(t) });
  }
}

/** Buang record yang tidak bermakna atau di luar jangkauan kolom DB. */
function push(out: RawFlow[], f: RawFlow): void {
  if (!f.srcIp || !f.dstIp) return;
  if (f.bytes <= 0 || !Number.isSafeInteger(f.bytes) || !Number.isSafeInteger(f.packets)) return;
  if (f.srcPort > 65535 || f.dstPort > 65535 || f.inputIf > MAX_U32 || f.outputIf > MAX_U32) return;
  out.push(f);
}

const ipv4 = (b: Buffer, o: number): string => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;

function uint(b: Buffer, o: number, len: number): number {
  if (len === 0) return 0;
  if (len <= 6) return b.readUIntBE(o, len);
  let n = 0;
  for (let i = 0; i < len; i++) n = n * 256 + b[o + i]!;
  return n;
}

/** Selisih sysUptime 32-bit; tahan terhadap wrap setiap ±49 hari. */
const uptimeDiff = (later: number, earlier: number): number => {
  const d = (later - earlier) >>> 0;
  return d > 0x7fffffff ? 0 : clampDuration(d);
};
const clampAge = (ms: number): number => (ms > 0 && ms <= MAX_AGE_MS ? Math.round(ms) : 0);
const clampDuration = (ms: number): number => (ms > 0 ? Math.min(Math.round(ms), MAX_U32) : 0);
