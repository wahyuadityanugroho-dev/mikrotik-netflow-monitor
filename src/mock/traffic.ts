import type { RawFlow } from '../shared/types';

/** Prefix contoh milik platform nyata, plus alamat yang sengaja tidak terpetakan. */
const REMOTES: { weight: number; nets: string[]; ports: [number, number][]; avgBytes: number }[] = [
  { weight: 30, nets: ['142.250.4', '172.217.194', '74.125.200', '173.194.10', '208.117.230'], ports: [[17, 443], [6, 443]], avgBytes: 520_000 },   // Google / YouTube
  { weight: 24, nets: ['157.240.208', '31.13.95', '157.240.13', '179.60.193'], ports: [[6, 443], [17, 443], [6, 5222]], avgBytes: 380_000 },          // Meta
  { weight: 15, nets: ['71.18.7', '101.45.248', '139.177.235', '147.160.176'], ports: [[6, 443], [17, 443]], avgBytes: 610_000 },                    // TikTok
  { weight: 5, nets: ['45.57.40', '23.246.20', '198.38.118'], ports: [[6, 443]], avgBytes: 1_100_000 },                                              // Netflix
  { weight: 8, nets: ['104.16.132', '172.67.70', '104.21.33'], ports: [[6, 443], [17, 443], [6, 80]], avgBytes: 130_000 },                           // Cloudflare
  { weight: 5, nets: ['23.45.100', '104.84.150', '184.28.90'], ports: [[6, 443], [6, 80]], avgBytes: 420_000 },                                      // Akamai
  { weight: 4, nets: ['13.107.42', '52.98.40', '40.126.35'], ports: [[6, 443]], avgBytes: 220_000 },                                                 // Microsoft
  { weight: 2, nets: ['149.154.167', '91.108.56'], ports: [[6, 443]], avgBytes: 90_000 },                                                            // Telegram
  { weight: 7, nets: ['198.51.100', '203.0.113'], ports: [[6, 443], [6, 80], [17, 27015], [6, 22]], avgBytes: 160_000 },                              // Tidak terpetakan
];
const DNS = ['8.8.8.8', '1.1.1.1'];
const TOTAL_WEIGHT = REMOTES.reduce((s, r) => s + r.weight, 0);

/** ifIndex contoh: 1 = uplink, 2..5 = distribusi. */
export const UPLINK_IF = 1;

const rnd = (n: number): number => Math.floor(Math.random() * n);
const pick = <T>(a: readonly T[]): T => a[rnd(a.length)]!;
/** Condong ke indeks kecil, sehingga selalu ada beberapa pemakai terbesar. */
const skewed = (n: number): number => Math.floor(n * Math.random() ** 2.6);
const expo = (mean: number): number => Math.max(60, Math.round(-Math.log(1 - Math.random()) * mean));

function client(): { ip: string; ifIndex: number } {
  const seg = skewed(4);
  return { ip: `10.${10 + seg * 10}.${rnd(2)}.${2 + skewed(240)}`, ifIndex: 2 + seg };
}

/** Siklus harian: sepi pukul 04.00, puncak pukul 20.00 waktu setempat. */
export function diurnal(date: Date): number {
  const h = date.getHours() + date.getMinutes() / 60;
  return 0.35 + 0.65 * (0.5 + 0.5 * Math.cos(((h - 20) / 24) * 2 * Math.PI));
}

function flow(p: Partial<RawFlow> & Pick<RawFlow, 'srcIp' | 'dstIp' | 'protocol' | 'bytes'>, meanPacket: number): RawFlow {
  const durationMs = 200 + rnd(55_000);
  return {
    srcPort: 0, dstPort: 0, tcpFlags: p.protocol === 6 ? 0x1b : 0, tos: 0, inputIf: 0, outputIf: 0,
    packets: Math.max(1, Math.round(p.bytes / meanPacket)), ageMs: rnd(3000), durationMs, ...p,
  };
}

/** Satu percakapan: biasanya sepasang flow, unduhan besar dan unggahan kecil. */
export function conversation(): RawFlow[] {
  const c = client();
  const roll = Math.random();
  const eph = 32_768 + rnd(28_000);
  if (roll < 0.1) {
    const base = { protocol: 17, inputIf: c.ifIndex, outputIf: UPLINK_IF };
    const dns = pick(DNS);
    return [
      flow({ ...base, srcIp: c.ip, dstIp: dns, srcPort: eph, dstPort: 53, bytes: 60 + rnd(40) }, 70),
      flow({ ...base, srcIp: dns, dstIp: c.ip, srcPort: 53, dstPort: eph, bytes: 120 + rnd(300), inputIf: UPLINK_IF, outputIf: c.ifIndex }, 200),
    ];
  }
  if (roll < 0.14) { // antar segmen lokal, mis. file server
    const s = client();
    return [flow({ srcIp: c.ip, dstIp: s.ip, srcPort: eph, dstPort: 445, protocol: 6, bytes: expo(300_000), inputIf: c.ifIndex, outputIf: s.ifIndex }, 1100)];
  }
  if (roll < 0.16) {
    return [flow({ srcIp: c.ip, dstIp: pick(DNS), protocol: 1, bytes: 84 * (1 + rnd(20)), inputIf: c.ifIndex, outputIf: UPLINK_IF }, 84)];
  }
  let w = Math.random() * TOTAL_WEIGHT;
  const r = REMOTES.find((x) => (w -= x.weight) < 0) ?? REMOTES[0]!;
  const remote = `${pick(r.nets)}.${1 + skewed(250)}`;
  const [protocol, port] = pick(r.ports);
  const down = expo(r.avgBytes);
  return [
    flow({ srcIp: remote, dstIp: c.ip, srcPort: port, dstPort: eph, protocol, bytes: down, inputIf: UPLINK_IF, outputIf: c.ifIndex }, 1250),
    flow({ srcIp: c.ip, dstIp: remote, srcPort: eph, dstPort: port, protocol, bytes: Math.max(60, Math.round(down * (0.03 + Math.random() * 0.12))), inputIf: c.ifIndex, outputIf: UPLINK_IF }, 180),
  ];
}
