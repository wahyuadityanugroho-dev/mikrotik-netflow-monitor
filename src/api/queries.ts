import type { Enricher, PlatformDef } from '../shared/enricher';
import { portName, protocolName } from '../shared/services';
import { PLATFORM_INTERNAL, PLATFORM_OTHER, type ExporterRow } from '../shared/types';
import type { Row, Storage } from '../storage/types';
import { badRequest } from './errors';
import { flowFilters, integer, text, Where, type Query } from './filters';
import type { Range } from './range';

const SERIES_LIMIT = 7;
export const FLOW_LIMIT_MAX = 1000;
export const CSV_LIMIT_MAX = 100_000;
/** Router memakai active-flow-timeout 1 menit, jadi jeda 3 menit sudah janggal. */
const ONLINE_SEC = 180, STALE_SEC = 900;

const num = (r: Row | undefined, k: string): number => Number(r?.[k] ?? 0);
const mbps = (bytes: number, seconds: number): number => (bytes * 8) / seconds / 1e6;
const now = (): number => Math.floor(Date.now() / 1000);

export interface SeriesSet { times: number[]; series: { name: string; values: number[] }[] }

export class Queries {
  constructor(private db: Storage, private enricher: Enricher, private platforms: () => PlatformDef[]) {}

  /**
   * Tabel terkecil yang masih bisa menjawab: data mentah untuk rentang pendek,
   * rollup per percakapan bila butuh IP, selain itu rollup trafik per menit.
   */
  private source(range: Range, needsIp: boolean) {
    const table = range.step < 60 || (needsIp && range.seconds <= 3600) ? 'flows'
      : needsIp ? 'conversations_5m' : 'traffic_1m';
    return { table, flows: table === 'flows' ? 'count(*)' : 'sum(flows)' };
  }

  private where(range: Range, q: Query): Where {
    return new Where(this.db.dialect).time(range.from, range.to)
      .ip(['exporter'], text(q, 'exporter'), 'exporter')
      .ip(['src_ip', 'dst_ip'], text(q, 'ip'), 'ip')
      .iface(integer(q, 'iface', 0xffffffff));
  }

  async overview(range: Range, q: Query) {
    const by = text(q, 'by') || 'direction';
    const [current, previous, sources, topProtocol, series, talkers, destinations, ports, conversations, platforms] = await Promise.all([
      this.totals(range, q),
      this.totals({ ...range, from: range.from - range.seconds, to: range.from }, q),
      this.activeSources(range, q),
      this.protocolShare(range, q),
      this.timeseries(range, q, by),
      this.topIps(range, q, 'src_ip'),
      this.topIps(range, q, 'dst_ip'),
      this.topPorts(range, q),
      this.topConversations(range, q),
      this.platformShare(range, q),
    ]);
    return {
      range,
      kpi: {
        mbps: mbps(current.bytes, range.seconds),
        prevMbps: previous.flows ? mbps(previous.bytes, range.seconds) : null,
        bytes: current.bytes,
        flowsPerSec: current.flows / range.seconds,
        prevFlowsPerSec: previous.flows ? previous.flows / range.seconds : null,
        activeSources: sources,
        topProtocol,
      },
      series,
      top: { talkers, destinations, ports, conversations },
      platforms,
    };
  }

  private async totals(range: Range, q: Query) {
    const t = this.source(range, !!text(q, 'ip'));
    const w = this.where(range, q);
    const [r] = await this.db.query(`SELECT sum(bytes) AS b, ${t.flows} AS f FROM ${t.table} ${w}`, w.params);
    return { bytes: num(r, 'b'), flows: num(r, 'f') };
  }

  private async activeSources(range: Range, q: Query): Promise<number> {
    const t = this.source(range, true);
    const w = this.where(range, q);
    const [r] = await this.db.query(`SELECT ${this.db.dialect.countDistinct('src_ip')} AS n FROM ${t.table} ${w}`, w.params);
    return num(r, 'n');
  }

  private async protocolShare(range: Range, q: Query) {
    const t = this.source(range, !!text(q, 'ip'));
    const w = this.where(range, q);
    const rows = await this.db.query(`SELECT protocol, sum(bytes) AS b FROM ${t.table} ${w} GROUP BY protocol ORDER BY b DESC`, w.params);
    const total = rows.reduce((s, r) => s + num(r, 'b'), 0);
    return rows.length && total ? { name: protocolName(num(rows[0], 'protocol')), share: num(rows[0], 'b') / total } : null;
  }

  async timeseries(range: Range, q: Query, by: string): Promise<SeriesSet> {
    if (by !== 'direction' && by !== 'protocol' && by !== 'platform') {
      throw badRequest('"by" harus direction, protocol, atau platform');
    }
    const t = this.source(range, !!text(q, 'ip'));
    const w = this.where(range, q);
    if (by === 'platform') w.add(`direction <> 'internal'`);
    const rows = await this.db.query(
      `SELECT ${this.db.dialect.bucket('ts', range.step, range.from)} AS t, ${by} AS k, sum(bytes) AS b FROM ${t.table} ${w} GROUP BY t, k`,
      w.params,
    );
    const name = (r: Row): string => (by === 'protocol' ? protocolName(num(r, 'k')) : String(r['k']));

    const totals = new Map<string, number>();
    for (const r of rows) totals.set(name(r), (totals.get(name(r)) ?? 0) + num(r, 'b'));
    // Platform memakai urutan tetap agar warnanya sama dengan panel lain.
    const fixed = by === 'platform' ? this.platforms().slice(0, SERIES_LIMIT).map((p) => p.name)
      : by === 'direction' ? ['in', 'out', 'internal', 'transit'] : null;
    const keep = fixed?.filter((n) => totals.has(n))
      ?? [...totals].sort((a, b) => b[1] - a[1]).slice(0, SERIES_LIMIT - 1).map(([n]) => n);
    const names = [...totals.keys()].every((n) => keep.includes(n)) ? keep : [...keep, PLATFORM_OTHER];

    const count = Math.round((range.to - range.from) / range.step);
    const series = names.map((n) => ({ name: n, values: new Array<number>(count).fill(0) }));
    const index = new Map(names.map((n, i) => [n, i]));
    for (const r of rows) {
      const slot = Math.round((num(r, 't') - range.from) / range.step);
      const s = series[index.get(name(r)) ?? names.length - 1];
      if (s && slot >= 0 && slot < count) s.values[slot]! += mbps(num(r, 'b'), range.step);
    }
    return { times: Array.from({ length: count }, (_, i) => range.from + i * range.step), series };
  }

  /** Label ringkas untuk sebuah IP: jaringan sendiri, platform, atau pemilik AS. */
  private describe(ip: string): string {
    const i = this.enricher.lookup(ip);
    return i.local ? 'Lokal' : i.platform ?? i.org;
  }

  private async topIps(range: Range, q: Query, col: 'src_ip' | 'dst_ip', limit = 10) {
    const t = this.source(range, true);
    const w = this.where(range, q);
    const rows = await this.db.query(
      `SELECT ${col}, sum(bytes) AS b, ${t.flows} AS f FROM ${t.table} ${w} GROUP BY ${col} ORDER BY b DESC LIMIT ${limit}`, w.params);
    return rows.map((r) => ({ ip: String(r[col]), label: this.describe(String(r[col])), bytes: num(r, 'b'), mbps: mbps(num(r, 'b'), range.seconds), flows: num(r, 'f') }));
  }

  private async topPorts(range: Range, q: Query, limit = 10) {
    const t = this.source(range, true);
    const w = this.where(range, q);
    const rows = await this.db.query(
      `SELECT protocol, app_port, sum(bytes) AS b, ${t.flows} AS f FROM ${t.table} ${w} GROUP BY protocol, app_port ORDER BY b DESC LIMIT ${limit}`, w.params);
    return rows.map((r) => ({
      protocol: protocolName(num(r, 'protocol')), port: num(r, 'app_port'), app: portName(num(r, 'app_port')),
      bytes: num(r, 'b'), mbps: mbps(num(r, 'b'), range.seconds), flows: num(r, 'f'),
    }));
  }

  private async topConversations(range: Range, q: Query, limit = 10) {
    const t = this.source(range, true);
    const w = this.where(range, q);
    const rows = await this.db.query(
      `SELECT src_ip, dst_ip, max(platform) AS pf, sum(bytes) AS b, ${t.flows} AS f FROM ${t.table} ${w}
       GROUP BY src_ip, dst_ip ORDER BY b DESC LIMIT ${limit}`, w.params);
    return rows.map((r) => ({
      src: String(r['src_ip']), dst: String(r['dst_ip']), platform: String(r['pf']),
      bytes: num(r, 'b'), mbps: mbps(num(r, 'b'), range.seconds), flows: num(r, 'f'),
    }));
  }

  /** Persentase dihitung dari trafik internet saja; lokal-ke-lokal dikeluarkan. */
  async platformShare(range: Range, q: Query, limit = 10) {
    const t = this.source(range, !!text(q, 'ip'));
    const w = this.where(range, q).add(`direction <> 'internal'`);
    const rows = await this.db.query(
      `SELECT platform, sum(bytes) AS b, sum(CASE WHEN direction = 'in' THEN bytes ELSE 0 END) AS bi,
              sum(CASE WHEN direction = 'out' THEN bytes ELSE 0 END) AS bo, ${t.flows} AS f
       FROM ${t.table} ${w} GROUP BY platform ORDER BY b DESC`, w.params);
    const total = rows.reduce((s, r) => s + num(r, 'b'), 0);
    const slots = new Map(this.platforms().slice(0, SERIES_LIMIT).map((p, i) => [p.name, i]));
    const shape = (name: string, list: Row[]) => {
      const sum = (k: string) => list.reduce((s, r) => s + num(r, k), 0);
      return {
        name, slot: slots.get(name) ?? null, bytes: sum('b'), bytesIn: sum('bi'), bytesOut: sum('bo'), flows: sum('f'),
        mbps: mbps(sum('b'), range.seconds), share: total ? sum('b') / total : 0,
      };
    };
    const known = rows.filter((r) => r['platform'] !== PLATFORM_OTHER);
    const rest = [...known.slice(limit), ...rows.filter((r) => r['platform'] === PLATFORM_OTHER)];
    const items = known.slice(0, limit).map((r) => shape(String(r['platform']), [r]));
    if (rest.length) items.push(shape(PLATFORM_OTHER, rest));
    return { totalBytes: total, totalMbps: mbps(total, range.seconds), items };
  }

  async platformPage(range: Range, q: Query) {
    const t = this.source(range, !!text(q, 'ip'));
    const w = this.where(range, q).eq('platform', PLATFORM_OTHER, 'String').add(`as_org <> ''`);
    const [share, series, orgs] = await Promise.all([
      this.platformShare(range, q),
      this.timeseries(range, q, 'platform'),
      this.db.query(`SELECT as_org, sum(bytes) AS b FROM ${t.table} ${w} GROUP BY as_org ORDER BY b DESC LIMIT 10`, w.params),
    ]);
    return {
      range, ...share, series,
      otherOrgs: orgs.map((r) => ({ org: String(r['as_org']), bytes: num(r, 'b'), share: share.totalBytes ? num(r, 'b') / share.totalBytes : 0 })),
    };
  }

  private flowWhere(q: Query): Where {
    const from = integer(q, 'from', 0xffffffff), to = integer(q, 'to', 0xffffffff);
    const window = integer(q, 'window', 366 * 86_400, 1) ?? 900;
    const end = to ?? now() + 1;
    const start = from ?? end - window;
    if (start >= end) throw badRequest('Waktu mulai harus sebelum waktu akhir');
    return flowFilters(new Where(this.db.dialect).time(start, end), q);
  }

  async flows(q: Query, maxLimit = FLOW_LIMIT_MAX) {
    const limit = integer(q, 'limit', maxLimit, 1) ?? 100;
    const sort = text(q, 'sort') || 'time';
    const order = ({ time: 'ts DESC', bytes: 'bytes DESC', packets: 'packets DESC' } as Record<string, string>)[sort];
    if (!order) throw badRequest('"sort" harus time, bytes, atau packets');
    const w = this.flowWhere(q);
    const rows = await this.db.query(
      `SELECT ${this.db.dialect.epoch('ts')} AS t, exporter, src_ip, dst_ip, src_port, dst_port, protocol, tcp_flags, input_if, output_if,
              bytes, packets, duration_ms, direction, src_asn, dst_asn, platform, as_org
       FROM flows ${w} ORDER BY ${order} LIMIT ${limit}`, w.params);
    return rows.map((r) => ({ ...r, protocol: protocolName(num(r, 'protocol')) }) as Row);
  }

  async flowTotals(q: Query) {
    const w = this.flowWhere(q);
    const [r] = await this.db.query(`SELECT count(*) AS n, sum(bytes) AS b, sum(packets) AS k FROM flows ${w}`, w.params);
    return { flows: num(r, 'n'), bytes: num(r, 'b'), packets: num(r, 'k') };
  }

  async filterOptions() {
    const to = now(), from = to - 86_400;
    const w1 = new Where(this.db.dialect).time(from, to), w2 = new Where(this.db.dialect).time(from, to);
    const [inputs, outputs, exporters] = await Promise.all([
      this.db.query(`SELECT DISTINCT input_if AS i FROM traffic_1m ${w1}`, w1.params),
      this.db.query(`SELECT DISTINCT output_if AS i FROM traffic_1m ${w2}`, w2.params),
      this.db.loadExporters(),
    ]);
    return {
      interfaces: [...new Set([...inputs, ...outputs].map((r) => num(r, 'i')))].sort((a, b) => a - b),
      exporters: exporters.map((e) => e.exporter),
      platforms: [...this.platforms().map((p) => p.name), PLATFORM_OTHER, PLATFORM_INTERNAL],
    };
  }

  async exporters() {
    const t = now();
    const status = (e: ExporterRow) => (t - e.last_seen <= ONLINE_SEC ? 'online' : t - e.last_seen <= STALE_SEC ? 'stale' : 'offline');
    return (await this.db.loadExporters()).map((e) => ({ ...e, status: status(e), age: Math.max(0, t - e.last_seen) }));
  }

  /** Laju satu menit terakhir; digeser 5 detik agar batch yang berjalan sempat masuk. */
  async live() {
    const to = now() - 5;
    const w = new Where(this.db.dialect).time(to - 60, to);
    const [rows, exporters] = await Promise.all([
      this.db.query(`SELECT direction, sum(bytes) AS b, count(*) AS f FROM flows ${w} GROUP BY direction`, w.params),
      this.exporters(),
    ]);
    const rate = (d?: string) => mbps(rows.filter((r) => !d || r['direction'] === d).reduce((s, r) => s + num(r, 'b'), 0), 60);
    return {
      at: to, mbps: rate(), inMbps: rate('in'), outMbps: rate('out'),
      flowsPerSec: rows.reduce((s, r) => s + num(r, 'f'), 0) / 60,
      exportersOnline: exporters.filter((e) => e.status === 'online').length, exportersTotal: exporters.length,
    };
  }
}
