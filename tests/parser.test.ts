import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlowParser, ParseError } from '../src/collector/parser';
import { encodeIpfix, encodeV5, encodeV9 } from '../src/mock/encoder';
import type { RawFlow } from '../src/shared/types';

const NOW = 1_800_000_000_000;
const clock = { nowMs: NOW, uptimeMs: 5_000_000 };
const sample: RawFlow = {
  srcIp: '142.250.4.10', dstIp: '10.10.1.5', srcPort: 443, dstPort: 51000, protocol: 6, tcpFlags: 0x1b, tos: 0,
  inputIf: 1, outputIf: 3, bytes: 1_500_000, packets: 1100, ageMs: 2000, durationMs: 30_000,
};

test('v5: record ditulis tangan sesuai tata letak Cisco', () => {
  const hex =
    '0005' + '0001' + '00010000' + '6b49d200' + '00000000' + '00000001' + '0000' + '0000' + // header 24 byte
    '0a0a0a05' + '08080808' + '00000000' + '0002' + '0001' + '00000003' + '000000b4' +
    '0000f000' + '0000fc18' + 'c350' + '0035' + '00' + '00' + '11' + '00' + '0000' + '0000' + '18' + '00' + '0000';
  const { flows, version } = new FlowParser().parse(Buffer.from(hex, 'hex'), 'r1');
  assert.equal(version, 'v5');
  assert.deepEqual(flows, [{
    srcIp: '10.10.10.5', dstIp: '8.8.8.8', inputIf: 2, outputIf: 1, packets: 3, bytes: 180, srcPort: 50000, dstPort: 53,
    tcpFlags: 0, protocol: 17, tos: 0, ageMs: 1000, durationMs: 0xfc18 - 0xf000,
  }]);
});

test('v5, v9, dan IPFIX menghasilkan flow yang sama', () => {
  for (const packet of [encodeV5([sample], clock, 1), encodeV9([sample], clock, 1, true), encodeIpfix([sample], clock, 1, true)]) {
    assert.deepEqual(new FlowParser().parse(packet, 'r1').flows, [sample]);
  }
});

test('data sebelum template dihitung, lalu terbaca setelah template tiba', () => {
  const p = new FlowParser();
  assert.deepEqual(p.parse(encodeV9([sample], clock, 1, false), 'r1'), { version: 'v9', flows: [], missingTemplate: 1 });
  p.parse(encodeV9([sample], clock, 2, true), 'r1');
  assert.equal(p.parse(encodeV9([sample, sample], clock, 3, false), 'r1').flows.length, 2);
  assert.equal(p.parse(encodeV9([sample], clock, 1, false), 'r2').missingTemplate, 1, 'template router lain tidak dipakai');
});

test('IPFIX MikroTik: waktu memakai systemInitTimeMilliseconds, field enterprise dan variabel dilewati', () => {
  const fields = [[8, 4], [12, 4], [1, 4], [2, 4], [21, 4], [22, 4], [160, 8], [0x8001, 65535]] as const;
  const tpl: number[] = [];
  const u16 = (n: number) => tpl.push(n >> 8, n & 255);
  u16(300); u16(fields.length);
  for (const [id, len] of fields) { u16(id); u16(len); if (id & 0x8000) { u16(0); u16(14988); } }
  const rec = Buffer.alloc(36);
  Buffer.from([10, 0, 0, 1, 1, 1, 1, 1]).copy(rec);
  rec.writeUInt32BE(900, 8); rec.writeUInt32BE(9, 12); rec.writeUInt32BE(97_000, 16); rec.writeUInt32BE(90_000, 20);
  rec.writeBigUInt64BE(BigInt(NOW - 100_000), 24);
  rec.writeUInt8(3, 32); // field panjang variabel: 3 byte
  const set = (id: number, b: Buffer) => { const h = Buffer.alloc(4); h.writeUInt16BE(id); h.writeUInt16BE(4 + b.length, 2); return Buffer.concat([h, b]); };
  const body = Buffer.concat([set(2, Buffer.from(tpl)), set(300, rec)]);
  const head = Buffer.alloc(16);
  head.writeUInt16BE(10); head.writeUInt16BE(16 + body.length, 2); head.writeUInt32BE(NOW / 1000, 4);
  const [f] = new FlowParser().parse(Buffer.concat([head, body]), 'r1').flows;
  assert.equal(f?.bytes, 900);
  assert.equal(f?.ageMs, 3000);
  assert.equal(f?.durationMs, 7000);
});

test('uptime yang berputar kembali ke nol tetap menghasilkan umur yang benar', () => {
  const p = encodeV5([{ ...sample, ageMs: 0, durationMs: 0 }], { nowMs: NOW, uptimeMs: 1000 }, 1);
  p.writeUInt32BE(0xffffffff - 999, 24 + 24);
  p.writeUInt32BE(0xffffffff - 999, 24 + 28);
  assert.equal(new FlowParser().parse(p, 'r1').flows[0]?.ageMs, 2000);
});

test('paket rusak ditolak tanpa membuat parser macet', () => {
  const p = new FlowParser();
  const good = encodeV9([sample], clock, 1, true);
  for (const bad of [Buffer.alloc(0), Buffer.from('halo dunia, bukan netflow'), good.subarray(0, good.length - 9), encodeV5([sample], clock, 1).subarray(0, 60)]) {
    assert.throws(() => p.parse(bad, 'r1'), ParseError);
  }
  // Fuzz: hanya ParseError yang boleh keluar.
  for (let i = 0; i < 20_000; i++) {
    const b = Buffer.from(i % 2 ? good : encodeIpfix([sample], clock, 1, true));
    for (let k = 0; k < 4; k++) b[2 + Math.floor(Math.random() * (b.length - 2))] = Math.floor(Math.random() * 256);
    try { p.parse(b, `r${i % 50}`); } catch (e) { assert.ok(e instanceof ParseError, String(e)); }
  }
});
