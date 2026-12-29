import { parseCidr, formatIp } from '../shared/ip';
import { parseProtocol } from '../shared/services';
import type { Dialect, Param, ParamType } from '../storage/types';
import { badRequest } from './errors';

export type Query = Record<string, string | string[] | undefined>;

export const text = (q: Query, name: string): string => {
  const v = q[name];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
};

export function integer(q: Query, name: string, max: number, min = 0): number | null {
  const s = text(q, name);
  if (!s) return null;
  const n = Number(s);
  if (!/^\d+$/.test(s) || n > max || n < min) throw badRequest(`"${name}" harus bilangan bulat ${min} sampai ${max}`);
  return n;
}

/** Mengumpulkan syarat WHERE beserta parameternya. */
export class Where {
  readonly params: Param[] = [];
  private parts: string[] = [];
  constructor(private d: Dialect) {}

  bind(value: string | number, type: ParamType): string {
    this.params.push({ value, type });
    return this.d.placeholder(this.params.length - 1, type);
  }
  add(sql: string): this { this.parts.push(sql); return this; }

  time(from: number, to: number): this {
    return this.add(`ts >= ${this.d.tsParam(this.bind(from, 'UInt32'))}`)
      .add(`ts < ${this.d.tsParam(this.bind(to, 'UInt32'))}`);
  }
  eq(col: string, value: string | number | null, type: ParamType): this {
    return value === null || value === '' ? this : this.add(`${col} = ${this.bind(value, type)}`);
  }
  private ipRange(col: string, cidr: string, name: string): string {
    const c = parseCidr(cidr);
    if (!c) throw badRequest(`"${name}" bukan IP atau CIDR yang valid: ${cidr}`);
    return `(${col} >= ${this.bind(formatIp(c.lo), 'Ip')} AND ${col} <= ${this.bind(formatIp(c.hi), 'Ip')})`;
  }
  ip(cols: string[], cidr: string, name: string): this {
    return cidr ? this.add(`(${cols.map((c) => this.ipRange(c, cidr, name)).join(' OR ')})`) : this;
  }
  iface(value: number | null): this {
    if (value === null) return this;
    return this.add(`(input_if = ${this.bind(value, 'UInt32')} OR output_if = ${this.bind(value, 'UInt32')})`);
  }
  toString(): string { return this.parts.length ? `WHERE ${this.parts.join(' AND ')}` : ''; }
}

export function flowFilters(w: Where, q: Query): Where {
  w.ip(['exporter'], text(q, 'exporter'), 'exporter')
    .ip(['src_ip'], text(q, 'src'), 'src')
    .ip(['dst_ip'], text(q, 'dst'), 'dst')
    .ip(['src_ip', 'dst_ip'], text(q, 'ip'), 'ip')
    .iface(integer(q, 'iface', 0xffffffff))
    .eq('platform', text(q, 'platform'), 'String')
    .eq('direction', text(q, 'direction'), 'String');
  const port = integer(q, 'port', 65535);
  if (port !== null) w.add(`(src_port = ${w.bind(port, 'UInt32')} OR dst_port = ${w.bind(port, 'UInt32')})`);
  const proto = text(q, 'protocol');
  if (proto) {
    const n = parseProtocol(proto);
    if (n === null) throw badRequest(`Protokol "${proto}" tidak dikenal. Pakai nama (tcp) atau nomor (6)`);
    w.eq('protocol', n, 'UInt32');
  }
  return w;
}
