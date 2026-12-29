import { isIP, isIPv4 } from 'node:net';

/**
 * Semua alamat dinormalkan ke 16 byte (IPv4 => ::ffff:a.b.c.d), sehingga
 * pencocokan CIDR untuk v4 dan v6 memakai logika yang sama.
 */
export function parseIp(input: string): Buffer | null {
  const s = input.trim();
  const kind = isIP(s);
  if (kind === 0 || s.includes('%')) return null;
  const out = Buffer.alloc(16);
  if (kind === 4) {
    out[10] = out[11] = 0xff;
    s.split('.').forEach((o, i) => { out[12 + i] = Number(o); });
    return out;
  }
  let text = s;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (isIPv4(tail)) {
    const [a, b, c, d] = tail.split('.').map(Number) as [number, number, number, number];
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', rest] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const groups = rest === undefined
    ? left
    : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right];
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16), i * 2));
  return out;
}

const isMapped = (b: Uint8Array): boolean => {
  for (let i = 0; i < 10; i++) if (b[i] !== 0) return false;
  return b[10] === 0xff && b[11] === 0xff;
};

export function formatIp(b: Uint8Array): string {
  if (isMapped(b)) return `${b[12]}.${b[13]}.${b[14]}.${b[15]}`;
  const g: number[] = [];
  for (let i = 0; i < 16; i += 2) g.push((b[i]! << 8) | b[i + 1]!);
  // Rangkaian nol terpanjang (minimal dua grup) diringkas menjadi "::".
  let best = -1, bestLen = 1;
  for (let i = 0; i < 8; i++) {
    let n = 0;
    while (i + n < 8 && g[i + n] === 0) n++;
    if (n > bestLen) { best = i; bestLen = n; }
    if (n > 0) i += n - 1;
  }
  const hex = (a: number[]) => a.map((x) => x.toString(16)).join(':');
  return best < 0 ? hex(g) : `${hex(g.slice(0, best))}::${hex(g.slice(best + bestLen))}`;
}

export interface Cidr { lo: Buffer; hi: Buffer; prefix: number }

/** Menerima "10.0.0.0/8", "2404:6800::/32", atau satu alamat. */
export function parseCidr(input: string): Cidr | null {
  const parts = input.trim().split('/');
  if (parts.length > 2) return null;
  const ip = parseIp(parts[0]!);
  if (!ip) return null;
  const v4 = isIPv4(parts[0]!.trim());
  const max = v4 ? 32 : 128;
  let len = max;
  if (parts[1] !== undefined) {
    if (!/^\d{1,3}$/.test(parts[1])) return null;
    len = Number(parts[1]);
    if (len > max) return null;
  }
  const prefix = v4 ? len + 96 : len;
  const lo = maskIp(ip, prefix);
  const hi = Buffer.from(lo);
  for (let i = 0; i < 16; i++) {
    const bits = Math.min(8, Math.max(0, prefix - i * 8));
    hi[i] = hi[i]! | (0xff >> bits);
  }
  return { lo, hi, prefix };
}

function maskIp(ip: Uint8Array, prefix: number): Buffer {
  const out = Buffer.from(ip);
  for (let i = 0; i < 16; i++) {
    const bits = Math.min(8, Math.max(0, prefix - i * 8));
    out[i] = out[i]! & (0xff << (8 - bits));
  }
  return out;
}

/** Longest-prefix match: satu hash map per panjang prefix. */
export class PrefixTable<T> {
  private byLength = new Map<number, Map<string, T>>();
  private lengths: number[] = [];

  add(cidr: string, value: T): void {
    const c = parseCidr(cidr);
    if (!c) throw new Error(`Prefix tidak valid: "${cidr}"`);
    let m = this.byLength.get(c.prefix);
    if (!m) {
      this.byLength.set(c.prefix, (m = new Map()));
      this.lengths = [...this.byLength.keys()].sort((a, b) => b - a);
    }
    m.set(c.lo.toString('latin1'), value);
  }

  lookup(ip: Uint8Array): T | undefined {
    for (const len of this.lengths) {
      const hit = this.byLength.get(len)!.get(maskIp(ip, len).toString('latin1'));
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
}
