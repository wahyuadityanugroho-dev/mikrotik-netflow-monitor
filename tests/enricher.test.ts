import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../src/shared/config';
import { Enricher, loadPlatforms } from '../src/shared/enricher';
import { formatIp, parseCidr, parseIp } from '../src/shared/ip';

const platforms = loadPlatforms(path.join(ROOT, 'config', 'platforms.json'));
const asn = (ip: string) => (ip === '198.51.100.9' ? { asn: 32934, org: 'Facebook, Inc.' } : ip === '198.51.100.8' ? { asn: 64500, org: 'Contoh ISP' } : null);
const e = new Enricher(platforms, ['10.0.0.0/8', '203.0.113.0/24'], asn);
const cls = (srcIp: string, dstIp: string, srcPort = 443, dstPort = 50000) => e.classify({ srcIp, dstIp, srcPort, dstPort });

test('IP: bolak-balik dan CIDR', () => {
  for (const s of ['1.2.3.4', '2404:6800:4003::200e', '::1', '::', 'fe80::1:0:0:2', '1:2:3:4:5:6:7:8']) assert.equal(formatIp(parseIp(s)!), s);
  assert.equal(formatIp(parseIp('::ffff:10.0.0.1')!), '10.0.0.1');
  const c = parseCidr('10.20.30.40/20')!;
  assert.deepEqual([formatIp(c.lo), formatIp(c.hi)], ['10.20.16.0', '10.20.31.255']);
  for (const bad of ['10.0.0.0/33', 'abc', '1.2.3', '10.0.0.0/', '1.1.1.1/8/9']) assert.equal(parseCidr(bad), null, bad);
});

test('platform dibaca dari sisi internet pada kedua arah', () => {
  assert.deepEqual([cls('142.250.4.1', '10.0.0.5').direction, cls('142.250.4.1', '10.0.0.5').platform], ['in', 'Google / YouTube']);
  assert.deepEqual([cls('10.0.0.5', '71.18.7.1').direction, cls('10.0.0.5', '71.18.7.1').platform], ['out', 'TikTok / ByteDance']);
  assert.equal(cls('203.0.113.7', '2a03:2880::1').platform, 'Meta (FB/IG/WA)');
  assert.deepEqual([cls('10.0.0.5', '10.1.1.1').direction, cls('10.0.0.5', '10.1.1.1').platform], ['internal', 'Internal']);
  assert.equal(cls('10.0.0.5', '224.0.0.5').direction, 'internal');
  assert.deepEqual([cls('157.240.1.1', '9.9.9.9').direction, cls('157.240.1.1', '9.9.9.9').platform], ['transit', 'Meta (FB/IG/WA)']);
});

test('ASN dipakai bila tidak ada prefix; ASN tak terpetakan menjadi Other dengan nama organisasi', () => {
  assert.deepEqual(cls('10.0.0.5', '198.51.100.9', 50000, 443), { direction: 'out', platform: 'Meta (FB/IG/WA)', as_org: 'Facebook, Inc.', src_asn: 0, dst_asn: 32934, app_port: 443 });
  assert.equal(cls('10.0.0.5', '198.51.100.8').platform, 'Other');
  assert.equal(cls('10.0.0.5', '198.51.100.8').as_org, 'Contoh ISP');
});

test('konfigurasi salah ditolak dan aturan lama bertahan', () => {
  assert.throws(() => e.setPlatforms([{ name: 'X', asns: [], prefixes: ['1.2.3.4/99'] }]));
  assert.equal(cls('10.0.0.5', '142.250.4.1').platform, 'Google / YouTube');
});
