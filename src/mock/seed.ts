import { parseArgs } from 'node:util';
import { toFlowRow } from '../collector/row';
import { config } from '../shared/config';
import { createEnricher } from '../shared/enricher';
import type { FlowRow } from '../shared/types';
import { createStorage } from '../storage';
import { conversation, diurnal } from './traffic';

/**
 * Mengisi riwayat tiruan langsung ke database agar rentang 24h dan 7d bisa
 * dilihat. Collector tidak dipakai karena waktu flow mengikuti jam penerimaan.
 */
async function main(): Promise<void> {
  const { values: a } = parseArgs({ options: {
    hours: { type: 'string', default: '24' },
    rate: { type: 'string', default: '10' },
    yes: { type: 'boolean', default: false },
  } });
  const hours = Number(a.hours), rate = Number(a.rate);
  if (!(hours > 0 && hours <= 24 * 30) || !(rate > 0 && rate <= 1000)) throw new Error('--hours 1..720, --rate 1..1000 (flow per detik)');
  if (!a.yes) throw new Error(`Perintah ini MENULIS data tiruan ke database ${config.db.driver} yang aktif. Tambahkan --yes untuk melanjutkan.`);

  const storage = await createStorage();
  await storage.migrate();
  const { enricher, close } = createEnricher(config);
  const end = Date.now(), start = end - hours * 3_600_000;
  let batch: FlowRow[] = [], total = 0;
  // Laju mock berjalan jauh lebih tinggi; byte diskalakan agar grafik menyambung.
  const scale = 200 / rate;
  for (let t = start; t < end; t += 60_000) {
    const n = rate * 60 * diurnal(new Date(t)) * (0.9 + Math.random() * 0.2);
    for (let i = 0; i < n;) {
      for (const f of conversation()) {
        i++;
        const at = t + Math.random() * 60_000;
        if (at < end) batch.push(toFlowRow({ ...f, ageMs: 0 }, '127.0.0.1', at, scale, enricher));
      }
      if (batch.length >= config.collector.batchSize) { total += batch.length; await storage.insertFlows(batch); batch = []; }
    }
  }
  if (batch.length) { total += batch.length; await storage.insertFlows(batch); }
  close();
  await storage.close();
  console.log(`${total} flow tiruan ditulis untuk ${hours} jam terakhir (exporter 127.0.0.1).`);
}

main().catch((e: unknown) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
