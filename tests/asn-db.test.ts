import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../src/shared/config';
import { createEnricher } from '../src/shared/enricher';

/** Penulis MMDB minimal: satu prefix IPv4 /24 di pohon IPv6, seperti GeoLite2-ASN. */
const str = (s: string): Buffer => Buffer.concat([
  s.length < 29 ? Buffer.from([0x40 | s.length]) : Buffer.from([0x40 | 29, s.length - 29]), Buffer.from(s),
]);
const u32 = (n: number): Buffer => { const b = Buffer.alloc(5); b[0] = 0xc4; b.writeUInt32BE(n, 1); return b; };
const u16 = (n: number): Buffer => Buffer.from([0xa2, n >> 8, n & 255]);
const map = (o: Record<string, Buffer>): Buffer =>
  Buffer.concat([Buffer.from([0xe0 | Object.keys(o).length]), ...Object.entries(o).flatMap(([k, v]) => [str(k), v])]);

function mmdb(net: [number, number, number], asn: number, org: string): Buffer {
  const bits = [...Array<number>(96).fill(0), ...net.flatMap((o) => Array.from({ length: 8 }, (_, i) => (o >> (7 - i)) & 1))];
  const nodes = bits.length;
  const tree = Buffer.alloc(nodes * 6);
  bits.forEach((bit, i) => {
    tree.writeUIntBE(nodes, i * 6 + (bit ? 0 : 3), 3);
    tree.writeUIntBE(i + 1 < nodes ? i + 1 : nodes + 16, i * 6 + (bit ? 3 : 0), 3);
  });
  return Buffer.concat([
    tree, Buffer.alloc(16), map({ autonomous_system_number: u32(asn), autonomous_system_organization: str(org) }),
    Buffer.from('abcdef', 'hex'), Buffer.from('MaxMind.com'),
    map({
      node_count: u32(nodes), record_size: u16(24), ip_version: u16(6), database_type: str('GeoLite2-ASN'),
      languages: Buffer.from([0, 4]), binary_format_major_version: u16(2), binary_format_minor_version: u16(0),
      build_epoch: Buffer.from([4, 2, 0x60, 0, 0, 0]), description: map({ en: str('uji') }),
    }),
  ]);
}

test('berkas .mmdb dibaca dan ASN dipetakan ke platform', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nf-asn-'));
  const asnDbFile = path.join(dir, 'asn.mmdb');
  writeFileSync(asnDbFile, mmdb([198, 51, 100], 16509, 'AMAZON-02'));
  const { enricher, close } = createEnricher({ platformsFile: path.join(ROOT, 'config/platforms.json'), asnDbFile, localNetworks: ['10.0.0.0/8'] });
  try {
    assert.deepEqual(enricher.lookup('198.51.100.7'), { asn: 16509, org: 'AMAZON-02', platform: 'Amazon AWS', local: false });
    assert.deepEqual(enricher.lookup('9.9.9.9'), { asn: 0, org: '', platform: null, local: false });
  } finally {
    close();
    rmSync(dir, { recursive: true });
  }
});
