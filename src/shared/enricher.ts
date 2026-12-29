import { existsSync, readFileSync, unwatchFile, watchFile } from 'node:fs';
import { Reader, type AsnResponse } from 'maxmind';
import { parseIp, PrefixTable } from './ip';
import { createLogger, errText } from './logger';
import { servicePort } from './services';
import { PLATFORM_INTERNAL, PLATFORM_OTHER, type Direction, type RawFlow } from './types';

const log = createLogger('enricher');
const CACHE_LIMIT = 200_000;

export interface PlatformDef { name: string; asns: number[]; prefixes: string[] }
export interface IpInfo { asn: number; org: string; platform: string | null; local: boolean }
export type AsnLookup = (ip: string) => { asn: number; org: string } | null;

/** Alamat yang tidak pernah berupa tujuan internet. */
const NEVER_REMOTE = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '224.0.0.0/3', 'fe80::/10', 'ff00::/8', '::/128', '::1/128'];

export function loadPlatforms(file: string): PlatformDef[] {
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const items = (json as { platforms?: unknown }).platforms;
  if (!Array.isArray(items)) throw new Error('properti "platforms" harus berupa array');
  return items.map((it: Partial<PlatformDef>, i) => {
    if (typeof it.name !== 'string' || !it.name.trim()) throw new Error(`platforms[${i}]: "name" wajib diisi`);
    const asns = it.asns ?? [], prefixes = it.prefixes ?? [];
    if (!Array.isArray(asns) || asns.some((a) => !Number.isInteger(a))) {
      throw new Error(`${it.name}: "asns" harus berisi angka, misalnya 32934`);
    }
    if (!Array.isArray(prefixes)) throw new Error(`${it.name}: "prefixes" harus berupa array`);
    return { name: it.name.trim(), asns, prefixes };
  });
}

export class Enricher {
  private prefixes = new PrefixTable<string>();
  private asnToPlatform = new Map<number, string>();
  private local = new PrefixTable<true>();
  private cache = new Map<string, IpInfo>();

  constructor(platforms: PlatformDef[], localNetworks: string[], private asnLookup: AsnLookup = () => null) {
    for (const n of [...NEVER_REMOTE, ...localNetworks]) this.local.add(n, true);
    this.setPlatforms(platforms);
  }

  setPlatforms(platforms: PlatformDef[]): void {
    // Bangun dulu baru tukar: berkas yang rusak tidak merusak aturan aktif.
    const prefixes = new PrefixTable<string>();
    const asns = new Map<number, string>();
    for (const p of platforms) {
      for (const c of p.prefixes) prefixes.add(c, p.name);
      for (const a of p.asns) if (!asns.has(a)) asns.set(a, p.name);
    }
    this.prefixes = prefixes;
    this.asnToPlatform = asns;
    this.cache.clear();
  }

  setAsnLookup(fn: AsnLookup): void {
    this.asnLookup = fn;
    this.cache.clear();
  }

  lookup(ip: string): IpInfo {
    const cached = this.cache.get(ip);
    if (cached) return cached;
    const bytes = parseIp(ip);
    const local = !bytes || this.local.lookup(bytes) === true;
    const as = this.asnLookup(ip);
    const info: IpInfo = {
      asn: as?.asn ?? 0,
      org: as?.org ?? '',
      platform: (bytes && this.prefixes.lookup(bytes)) ?? (as ? this.asnToPlatform.get(as.asn) : undefined) ?? null,
      local,
    };
    if (this.cache.size >= CACHE_LIMIT) this.cache.clear();
    this.cache.set(ip, info);
    return info;
  }

  classify(f: Pick<RawFlow, 'srcIp' | 'dstIp' | 'srcPort' | 'dstPort'>) {
    const src = this.lookup(f.srcIp), dst = this.lookup(f.dstIp);
    const direction: Direction = src.local
      ? (dst.local ? 'internal' : 'out')
      : (dst.local ? 'in' : 'transit');
    // Platform selalu dibaca dari sisi internet: unduhan dari YouTube datang
    // dengan IP Google sebagai *source*, bukan destination.
    const remote = direction === 'in' ? src
      : direction === 'transit' && !dst.platform && src.platform ? src
      : dst;
    return {
      direction,
      platform: direction === 'internal' ? PLATFORM_INTERNAL : remote.platform ?? PLATFORM_OTHER,
      as_org: direction === 'internal' ? '' : remote.org,
      src_asn: src.asn,
      dst_asn: dst.asn,
      app_port: servicePort(f.srcPort, f.dstPort),
    };
  }
}

function openAsnDb(file: string): AsnLookup {
  const reader = new Reader<AsnResponse>(readFileSync(file));
  return (ip) => {
    const r = reader.get(ip);
    return r ? { asn: r.autonomous_system_number, org: r.autonomous_system_organization ?? '' } : null;
  };
}

/** Memuat platforms.json dan mmdb, lalu memuat ulang saat berkasnya berubah. */
export function createEnricher(opts: { platformsFile: string; asnDbFile: string; localNetworks: string[] }) {
  const enricher = new Enricher(loadPlatforms(opts.platformsFile), opts.localNetworks);

  const loadAsn = () => {
    if (!existsSync(opts.asnDbFile)) {
      log.warn('Database ASN tidak ditemukan; klasifikasi hanya memakai prefix di platforms.json', { file: opts.asnDbFile });
      return;
    }
    try {
      enricher.setAsnLookup(openAsnDb(opts.asnDbFile));
      log.info('Database ASN dimuat', { file: opts.asnDbFile });
    } catch (e) {
      log.error('Database ASN gagal dibaca', { error: errText(e) });
    }
  };
  loadAsn();

  watchFile(opts.platformsFile, { interval: 10_000, persistent: false }, () => {
    try {
      enricher.setPlatforms(loadPlatforms(opts.platformsFile));
      log.info('platforms.json dimuat ulang');
    } catch (e) {
      log.error('platforms.json tidak valid, aturan lama tetap dipakai', { error: errText(e) });
    }
  });
  watchFile(opts.asnDbFile, { interval: 60_000, persistent: false }, loadAsn);

  return { enricher, close: () => { unwatchFile(opts.platformsFile); unwatchFile(opts.asnDbFile); } };
}
