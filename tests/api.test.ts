import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { hashLogin } from '../src/api/access';
import { Queries } from '../src/api/queries';
import { buildServer, csvCell } from '../src/api/server';
import { Batcher } from '../src/collector/batcher';
import { toFlowRow } from '../src/collector/row';
import { config, ROOT } from '../src/shared/config';
import { Enricher, loadPlatforms } from '../src/shared/enricher';
import type { RawFlow } from '../src/shared/types';
import type { Storage } from '../src/storage/types';

/** TEST_DB=clickhouse menjalankan rangkaian yang sama terhadap ClickHouse sungguhan. */
async function openStorage(): Promise<Storage> {
  if (process.env['TEST_DB'] === 'clickhouse') {
    const { ClickHouseStorage } = await import('../src/storage/clickhouse.js');
    const { createClient } = await import('@clickhouse/client');
    const opts = { ...config.db.clickhouse, database: 'netflow_test' };
    const admin = createClient({ ...opts, database: 'default' });
    await admin.command({ query: 'DROP DATABASE IF EXISTS netflow_test' });
    await admin.close();
    return new ClickHouseStorage(opts, { raw: 7, rollup: 90 });
  }
  const { SqliteStorage } = await import('../src/storage/sqlite.js');
  return new SqliteStorage(':memory:', { raw: 7, rollup: 90 });
}

const platforms = loadPlatforms(path.join(ROOT, 'config', 'platforms.json'));
const enricher = new Enricher(platforms, ['10.0.0.0/8']);
let db: Storage, app: FastifyInstance;

const base: RawFlow = {
  srcIp: '142.250.4.10', dstIp: '10.10.1.5', srcPort: 443, dstPort: 51000, protocol: 6, tcpFlags: 0, tos: 0,
  inputIf: 1, outputIf: 3, bytes: 6_000_000, packets: 10, ageMs: 0, durationMs: 0,
};
const flows: RawFlow[] = [
  base,
  { ...base, srcIp: '10.10.1.5', dstIp: '142.250.4.10', srcPort: 51000, dstPort: 443, inputIf: 3, outputIf: 1, bytes: 1_000_000 },
  { ...base, srcIp: '157.240.1.1', dstIp: '10.10.2.6', protocol: 17, outputIf: 4, bytes: 2_000_000 },
  { ...base, srcIp: '198.51.100.1', bytes: 1_000_000 },
  { ...base, srcIp: '10.10.1.5', dstIp: '10.20.0.1', srcPort: 51000, dstPort: 445, bytes: 5_000_000 },
  { ...base, srcIp: '2404:6800::1', dstIp: '2001:db8::5', bytes: 500 }, // transit IPv6
];
const at = Date.now();

before(async () => {
  db = await openStorage();
  await db.migrate();
  await db.migrate(); // harus idempoten
  const rows = flows.map((f) => toFlowRow(f, '192.0.2.1', at - 420_000, 1, enricher));
  await db.insertFlows(rows.slice(0, 3));
  await db.insertFlows(rows.slice(3)); // rollup harus menjumlah lintas batch
  await db.saveExporters([{ exporter: '192.0.2.1', version: 'v9', first_seen: 1_700_000_000, last_seen: Math.floor(at / 1000), packets: 2, flows: 6, bytes: 9, missing_template: 0, parse_errors: 0 }]);
  app = await buildServer(new Queries(db, enricher, () => platforms));
});
after(async () => { await app.close(); await db.close(); });

const get = async (url: string) => {
  const r = await app.inject(url);
  return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
};

for (const range of ['15m', '1h', '6h', '24h', '7d']) {
  test(`overview ${range}: total, top, dan persentase konsisten`, async () => {
    for (const by of ['direction', 'protocol', 'platform']) {
      const { status, body } = await get(`/api/overview?range=${range}&by=${by}`);
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.kpi.bytes, 15_000_500);
      assert.equal(body.kpi.activeSources, 5);
      assert.equal(body.kpi.topProtocol.name, 'TCP');
      const seriesBytes = body.series.series.reduce((s: number, x: { values: number[] }) => s + x.values.reduce((a, b) => a + b, 0), 0) * body.range.step * 1e6 / 8;
      assert.ok(Math.abs(seriesBytes - (by === 'platform' ? 10_000_500 : 15_000_500)) < 1);
      assert.equal(body.top.talkers[0].ip, '142.250.4.10');
      assert.equal(body.top.talkers[0].label, 'Google / YouTube');
      assert.deepEqual([body.top.ports[0].port, body.top.ports[0].app], [443, 'HTTPS / QUIC']);
      assert.deepEqual([body.top.conversations[0].src, body.top.conversations[0].dst], ['142.250.4.10', '10.10.1.5']);
      const g = body.platforms.items[0];
      assert.deepEqual([g.name, g.bytesIn, g.bytesOut], ['Google / YouTube', 6_000_000, 1_000_000]);
      assert.equal(body.platforms.items.at(-1).name, 'Other');
      assert.ok(Math.abs(body.platforms.items.reduce((s: number, i: { share: number }) => s + i.share, 0) - 1) < 1e-9);
    }
  });
}

test('platform: filter IP klien dan interface', async () => {
  const ip = (await get('/api/platforms?range=1h&ip=10.10.2.0/24')).body;
  assert.deepEqual(ip.items.map((i: { name: string }) => i.name), ['Meta (FB/IG/WA)']);
  const iface = (await get('/api/platforms?range=24h&iface=4')).body;
  assert.equal(iface.totalBytes, 2_000_000);
});

test('flow explorer: semua filter', async () => {
  const n = async (q: string) => (await get(`/api/flows?window=3600&${q}`)).body.totals.flows;
  assert.equal(await n(''), 6);
  assert.equal(await n('src=10.0.0.0/8'), 2);
  assert.equal(await n('dst=10.10.1.5'), 2);
  assert.equal(await n('ip=2404:6800::/32'), 1);
  assert.equal(await n('port=445'), 1);
  assert.equal(await n('protocol=udp'), 1);
  assert.equal(await n('protocol=17'), 1);
  assert.equal(await n('iface=4'), 1);
  assert.equal(await n('direction=transit'), 1);
  assert.equal(await n('platform=Other'), 1);
  assert.equal(await n('exporter=192.0.2.9'), 0);
  assert.equal((await get('/api/flows?window=3600&limit=2&sort=bytes')).body.rows[0].bytes, 6_000_000);
  assert.equal((await get('/api/flows?window=60')).body.rows.length, 0);
});

test('masukan tidak valid menjadi 400, bukan SQL', async () => {
  for (const q of ['flows?src=1.2.3', "flows?ip=' OR 1=1", 'flows?port=99999', 'flows?limit=5000', 'flows?sort=x', 'flows?from=10&to=5', 'overview?range=9y', 'overview?by=x', 'platforms?iface=-1']) {
    const r = await get(`/api/${encodeURI(q)}`);
    assert.equal(r.status, 400, q);
    assert.ok(r.body.error);
  }
  assert.equal((await get(`/api/flows?platform=${encodeURIComponent("x' OR '1'='1")}`)).body.totals.flows, 0);
});

test('CSV, exporter, filter, dan live', async () => {
  const csv = (await get('/api/flows.csv?window=3600')).body as string;
  assert.equal(csv.trim().split('\r\n').length, 7);
  assert.match(csv, /^time_utc,exporter,src_ip/);
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  const [e] = (await get('/api/exporters')).body;
  assert.deepEqual([e.exporter, e.status, e.first_seen], ['192.0.2.1', 'online', 1_700_000_000]);
  assert.deepEqual((await get('/api/filters')).body.interfaces, [1, 3, 4]);
  assert.deepEqual((await get('/api/health')).body, { ok: true });
  assert.equal((await get('/api/tidak-ada')).status, 404);
});

test('batcher: menulis per batch, menyimpan saat DB gagal, membatasi memori', async () => {
  const batches: number[] = [];
  let fail = true;
  const b = new Batcher<number>(async (r) => { if (fail) throw new Error('db mati (disengaja)'); batches.push(r.length); }, { batchSize: 10, intervalMs: 60_000, maxRows: 25 });
  b.push(Array.from({ length: 30 }, (_, i) => i));
  await b.flush();
  assert.deepEqual([b.pending, b.dropped, batches.length], [25, 5, 0]);
  fail = false;
  await b.flush(true);
  assert.deepEqual([batches, b.pending], [[10, 10], 5]);
  await b.close();
  assert.deepEqual([batches, b.written], [[10, 10, 5], 25]);
});

test('UI: berkas ber-hash di-cache lama, sisanya selalu dicek ulang', { skip: !existsSync(path.join(ROOT, 'frontend/dist/index.html')) }, async () => {
  const cc = async (url: string) => { const r = await app.inject(url); return [r.statusCode, r.headers['cache-control']]; };
  const asset = /\/assets\/[^"]+\.js/.exec((await app.inject('/')).body)![0];
  assert.deepEqual(await cc(asset), [200, 'public, max-age=31536000, immutable']);
  for (const url of ['/', '/noc', '/sw.js', '/manifest.webmanifest']) assert.deepEqual(await cc(url), [200, 'no-cache'], url);
  assert.equal((await cc('/assets/versi-lama.js'))[0], 404);
  const manifest = (await app.inject('/manifest.webmanifest')).json();
  for (const i of manifest.icons) assert.equal((await cc(i.src))[0], 200, i.src);
});

test('login, pembatasan IP, dan nama aplikasi', async () => {
  const appName = 'NOC "Kantor" <1>';
  const s = await buildServer(new Queries(db, enricher, () => platforms), { appName, auth: await hashLogin('noc', 'rahasia-123'), allowedIps: ['192.0.2.10'] });
  const basic = (p: string) => ({ authorization: `Basic ${Buffer.from(`noc:${p}`).toString('base64')}` });
  const code = async (url: string, headers = {}, remoteAddress = '192.0.2.10') => (await s.inject({ url, headers, remoteAddress })).statusCode;
  try {
    assert.equal(await code('/api/exporters'), 401);
    assert.equal(await code('/api/exporters', basic('salah')), 401);
    assert.equal(await code('/api/exporters', basic('rahasia-123')), 200);
    assert.equal(await code('/api/exporters', basic('rahasia-123')), 200, 'dari cache');
    assert.equal(await code('/api/health'), 200);
    assert.equal(await code('/api/healthx'), 401);
    // IP lain ditolak walaupun password benar dan mengaku lewat X-Forwarded-For.
    assert.equal(await code('/api/exporters', { ...basic('rahasia-123'), 'x-forwarded-for': '192.0.2.10' }, '192.0.2.99'), 403);
    assert.equal(await code('/api/exporters', basic('rahasia-123'), '127.0.0.1'), 200);
    // Tebakan beruntun diblokir per klien di balik proxy, tanpa mengunci klien lain.
    const from = (ip: string, p: string) => code('/api/exporters', { ...basic(p), 'x-forwarded-for': ip });
    for (let i = 0; i < 20; i++) await from('198.51.100.7', 'salah');
    assert.equal(await from('198.51.100.7', 'rahasia-123'), 429);
    assert.equal(await from('198.51.100.8', 'rahasia-123'), 200);
    if (existsSync(path.join(ROOT, 'frontend/dist/index.html'))) {
      assert.match((await s.inject({ url: '/noc', headers: basic('rahasia-123') })).body, /<title>NOC &#34;Kantor&#34; &#60;1&#62;<\/title>/);
      assert.equal((await s.inject('/manifest.webmanifest')).json().name, appName);
    }
  } finally { await s.close(); }
  await assert.rejects(hashLogin('noc', 'pendek'));
  await assert.rejects(buildServer(new Queries(db, enricher, () => platforms), { appName, auth: 'rusak', allowedIps: [] }));
});
