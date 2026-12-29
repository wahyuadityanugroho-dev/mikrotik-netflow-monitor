import dgram from 'node:dgram';
import { parseArgs } from 'node:util';
import { config } from '../shared/config';
import type { RawFlow } from '../shared/types';
import { encodeIpfix, encodeV5, encodeV9, MAX_RECORDS, type Clock } from './encoder';
import { conversation, diurnal } from './traffic';

const HELP = `Pengirim NetFlow tiruan.

  npm run mock -- [opsi]

  --host <ip>        tujuan (default 127.0.0.1)
  --port <n>         port UDP (default COLLECTOR_PORT)
  --version <v>      5, 9, ipfix, atau mix (default 9)
  --rate <n>         flow per detik (default 200)
  --duration <dtk>   berhenti setelah sekian detik (default tanpa batas)
  --exporters <n>    jumlah router tiruan 127.0.0.1..n, hanya untuk tujuan lokal (default 1)
`;

const { values: a } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: String(config.collector.port) },
    version: { type: 'string', default: '9' },
    rate: { type: 'string', default: '200' },
    duration: { type: 'string', default: '0' },
    exporters: { type: 'string', default: '1' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (a.help) { console.log(HELP); process.exit(0); }

function number(name: string, raw: string, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) { console.error(`--${name} harus bilangan bulat ${min}..${max}`); process.exit(1); }
  return n;
}
const port = number('port', a.port, 1, 65535);
const rate = number('rate', a.rate, 1, 200_000);
const duration = number('duration', a.duration, 0, 86_400 * 30);
const count = number('exporters', a.exporters, 1, 20);
const cycle = { '5': ['v5'], '9': ['v9'], ipfix: ['ipfix'], mix: ['v5', 'v9', 'ipfix'] }[a.version] as ('v5' | 'v9' | 'ipfix')[] | undefined;
if (!cycle) { console.error('--version harus 5, 9, ipfix, atau mix'); process.exit(1); }
if (count > 1 && !a.host.startsWith('127.')) { console.error('--exporters lebih dari 1 hanya untuk tujuan 127.x.x.x'); process.exit(1); }

const TICK_MS = 200, TEMPLATE_EVERY = 20;
const started = Date.now();
const UPTIME_AT_START = 3 * 86_400_000;

const routers = Array.from({ length: count }, (_, i) => {
  const socket = dgram.createSocket('udp4');
  if (a.host.startsWith('127.')) socket.bind(0, `127.0.0.${i + 1}`);
  socket.on('error', (e) => { console.error('Gagal mengirim:', e.message); process.exit(1); });
  return { socket, version: cycle[i % cycle.length]!, seq: 0, packets: { v5: 0, v9: 0, ipfix: 0 } };
});

let sent = 0, carry = 0, turn = 0, last = started;

function send(flows: RawFlow[]): void {
  const r = routers[turn++ % routers.length]!;
  // Satu router tetap memakai satu versi, kecuali mode mix dengan satu router.
  const version = count === 1 ? cycle![turn % cycle!.length]! : r.version;
  const nowMs = Date.now();
  const clock: Clock = { nowMs, uptimeMs: UPTIME_AT_START + (nowMs - started) };
  const size = MAX_RECORDS[version];
  for (let i = 0; i < flows.length; i += size) {
    const chunk = flows.slice(i, i + size);
    // Dihitung per versi agar paket pertama tiap versi selalu membawa template.
    const tpl = r.packets[version] % TEMPLATE_EVERY === 0;
    const msg = version === 'v5' ? encodeV5(chunk, clock, r.seq)
      : version === 'v9' ? encodeV9(chunk, clock, r.seq, tpl)
      : encodeIpfix(chunk, clock, r.seq, tpl);
    r.socket.send(msg, port, a.host);
    r.packets[version]++;
    r.seq += version === 'v9' ? 1 : chunk.length;
    sent += chunk.length;
  }
}

const timer = setInterval(() => {
  const t = Date.now();
  carry += ((rate * (t - last)) / 1000) * diurnal(new Date());
  last = t;
  const flows: RawFlow[] = [];
  while (flows.length < carry) flows.push(...conversation());
  carry -= flows.length;
  if (flows.length) send(flows);
  if (duration && t - started >= duration * 1000) stop();
}, TICK_MS);
const report = setInterval(() => console.log(`${new Date().toLocaleTimeString()}  ${sent} flow terkirim ke ${a.host}:${port}`), 5000);

function stop(): void {
  clearInterval(timer);
  clearInterval(report);
  console.log(`Selesai: ${sent} flow terkirim`);
  setTimeout(() => { for (const r of routers) r.socket.close(); process.exit(0); }, 200);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log(`Mengirim ±${rate} flow/dtk (mengikuti siklus harian) versi ${a.version} ke ${a.host}:${port}. Ctrl+C untuk berhenti.`);
