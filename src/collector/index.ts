import dgram from 'node:dgram';
import { config } from '../shared/config';
import { createEnricher } from '../shared/enricher';
import { formatIp, parseIp, PrefixTable } from '../shared/ip';
import { createLogger, errText } from '../shared/logger';
import type { ExporterRow, FlowRow } from '../shared/types';
import { createStorage } from '../storage';
import { Batcher } from './batcher';
import { FlowParser } from './parser';
import { toFlowRow } from './row';

const log = createLogger('collector');
const STATS_INTERVAL_MS = 10_000;
const PURGE_INTERVAL_MS = 3_600_000;

async function main(): Promise<void> {
  const cfg = config.collector;
  const storage = await createStorage();
  await storage.migrate();

  const { enricher } = createEnricher(config);
  const parser = new FlowParser();
  const batcher = new Batcher<FlowRow>((rows) => storage.insertFlows(rows), {
    batchSize: cfg.batchSize, intervalMs: cfg.batchIntervalMs, maxRows: cfg.maxBufferRows,
  });

  const allowed = new PrefixTable<true>();
  for (const c of cfg.allowedExporters) allowed.add(c, true);
  if (!cfg.allowedExporters.length) {
    log.warn('ALLOWED_EXPORTERS kosong: paket dari semua IP diterima. Batasi lewat .env dan firewall.');
  }

  // Penghitung diteruskan dari DB agar total tidak kembali ke nol saat restart.
  const exporters = new Map<string, ExporterRow>();
  for (const e of await storage.loadExporters()) exporters.set(e.exporter, e);
  const dirty = new Set<string>();
  const rejected = new Map<string, number>();
  const verdicts = new Map<string, string | null>();

  /** Alamat exporter yang sudah dinormalkan, atau null bila tidak diizinkan. */
  const admit = (address: string): string | null => {
    let v = verdicts.get(address);
    if (v === undefined) {
      const bytes = parseIp(address.split('%')[0]!);
      const ok = bytes !== null && (!cfg.allowedExporters.length || allowed.lookup(bytes) === true);
      v = ok ? formatIp(bytes) : null;
      if (verdicts.size > 10_000) verdicts.clear();
      verdicts.set(address, v);
    }
    return v;
  };

  const socket = dgram.createSocket({ type: cfg.host.includes(':') ? 'udp6' : 'udp4' });

  socket.on('message', (msg, rinfo) => {
    const exporter = admit(rinfo.address);
    if (!exporter) {
      if (rejected.size < 1000) rejected.set(rinfo.address, (rejected.get(rinfo.address) ?? 0) + 1);
      return;
    }
    const now = Date.now();
    const sec = Math.floor(now / 1000);
    let st = exporters.get(exporter);
    if (!st) {
      st = { exporter, version: '', first_seen: sec, last_seen: sec, packets: 0, flows: 0, bytes: 0, missing_template: 0, parse_errors: 0 };
      exporters.set(exporter, st);
      log.info('Exporter baru terdeteksi', { exporter });
    }
    st.last_seen = sec;
    st.packets++;
    dirty.add(exporter);
    try {
      const packet = parser.parse(msg, exporter);
      st.version = packet.version;
      st.missing_template += packet.missingTemplate;
      if (!packet.flows.length) return;
      const rows = packet.flows.map((f) => toFlowRow(f, exporter, now, cfg.samplingRate, enricher));
      st.flows += rows.length;
      for (const r of rows) st.bytes += r.bytes;
      batcher.push(rows);
    } catch (e) {
      st.parse_errors++;
      log.debug('Paket tidak dapat dibaca', { exporter, error: errText(e) });
    }
  });

  let lastDropped = 0;
  const saveStats = async () => {
    if (batcher.dropped > lastDropped) {
      log.warn('Buffer penuh, flow dibuang', { baru: batcher.dropped - lastDropped, total: batcher.dropped });
      lastDropped = batcher.dropped;
    }
    if (rejected.size) {
      log.warn('Paket ditolak dari IP di luar ALLOWED_EXPORTERS', Object.fromEntries([...rejected].slice(0, 10)));
      rejected.clear();
    }
    if (!dirty.size) return;
    const names = [...dirty];
    dirty.clear();
    try {
      await storage.saveExporters(names.map((n) => exporters.get(n)!));
    } catch (e) {
      names.forEach((n) => dirty.add(n));
      log.error('Status exporter gagal disimpan', { error: errText(e) });
    }
  };
  const statsTimer = setInterval(() => void saveStats(), STATS_INTERVAL_MS);
  const purge = () => storage.purge().catch((e: unknown) => log.error('Pembersihan retensi gagal', { error: errText(e) }));
  const purgeTimer = setInterval(() => void purge(), PURGE_INTERVAL_MS);
  void purge();

  socket.on('error', (e) => {
    log.error('Socket UDP gagal', { error: errText(e) });
    process.exit(1);
  });
  socket.bind(cfg.port, cfg.host, () => {
    try {
      socket.setRecvBufferSize(cfg.recvBufferBytes);
      const actual = socket.getRecvBufferSize();
      if (actual < cfg.recvBufferBytes) {
        log.warn('Buffer UDP dibatasi kernel; naikkan net.core.rmem_max', { diminta: cfg.recvBufferBytes, didapat: actual });
      }
    } catch (e) {
      log.warn('Ukuran buffer UDP tidak dapat diatur', { error: errText(e) });
    }
    log.info('Mendengarkan NetFlow v5/v9/IPFIX', { host: cfg.host, port: cfg.port, db: storage.driver });
  });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    log.info('Berhenti, menulis sisa buffer');
    clearInterval(statsTimer);
    clearInterval(purgeTimer);
    socket.close();
    await batcher.close();
    await saveStats();
    await storage.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  // PM2 di Windows / shutdown_with_message
  process.on('message', (m) => { if (m === 'shutdown') void shutdown(); });
}

main().catch((e: unknown) => {
  log.error('Collector gagal dijalankan', { error: errText(e) });
  process.exit(1);
});
