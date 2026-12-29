import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useFilterOptions, useParams } from '../components/Filters';
import { ErrorNote, Loading } from '../components/ui';
import { query, usePoll, type FlowResult } from '../lib/api';
import { count, duration, stamp, volume } from '../lib/format';
import { label } from '../lib/labels';

const FIELDS = ['window', 'start', 'end', 'ip', 'src', 'dst', 'port', 'protocol', 'iface', 'platform', 'direction', 'exporter', 'limit'] as const;
type Form = Record<(typeof FIELDS)[number], string>;
const WINDOWS = [['900', '15 menit terakhir'], ['3600', '1 jam terakhir'], ['21600', '6 jam terakhir'], ['86400', '24 jam terakhir'], ['604800', '7 hari terakhir'], ['custom', 'Pilih waktu…']];
const DEFAULTS: Partial<Form> = { window: '900', limit: '100' };

const epoch = (local: string) => (local ? Math.floor(new Date(local).getTime() / 1000) : null);
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="grid gap-1 text-[13px] text-muted">{name}{children}</label>
);

export function Flows() {
  const { get, set } = useParams();
  const options = useFilterOptions();
  const applied = Object.fromEntries(FIELDS.map((f) => [f, get(f) || DEFAULTS[f] || ''])) as Form;
  const key = JSON.stringify(applied);
  const [form, setForm] = useState<Form>(applied);
  useEffect(() => setForm(JSON.parse(key) as Form), [key]);
  const sort = get('sort') || 'time';

  const { window: win, start, end, limit, ...filters } = applied;
  const time = win === 'custom' ? { from: epoch(start), to: epoch(end) } : { window: win };
  const { data, error, loading, reload } = usePoll<FlowResult>(`/api/flows?${query({ ...filters, ...time, limit, sort })}`);
  const csv = `/api/flows.csv?${query({ ...filters, ...time, sort })}`;

  const bind = (f: keyof Form) => ({ value: form[f], onChange: (e: { target: { value: string } }) => setForm({ ...form, [f]: e.target.value }) });
  const apply = (e: FormEvent) => {
    e.preventDefault();
    set(Object.fromEntries(FIELDS.map((f) => [f, form[f].trim()])));
    if (JSON.stringify(form) === key) void reload();
  };
  const pick = (patch: Partial<Form>) => set(patch as Record<string, string>);
  const SortHead = ({ id, children }: { id: string; children: ReactNode }) => (
    <th className={id === 'time' ? '' : 'num'} aria-sort={sort === id ? 'descending' : undefined}>
      <button type="button" className={sort === id ? 'font-semibold text-ink' : 'hover:text-ink'} onClick={() => set({ sort: id })}>{children}{sort === id && ' ▾'}</button>
    </th>
  );
  const Cell = ({ field, value, children }: { field: keyof Form; value: string; children?: ReactNode }) => (
    <button type="button" className="link text-left" title={`Filter ${value}`} onClick={() => pick({ [field]: value })}>{children ?? value}</button>
  );

  return (
    <div className="grid gap-3">
      <h1 className="text-lg font-semibold">Flow Explorer</h1>
      <form onSubmit={apply} className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-line bg-panel p-3 sm:grid-cols-3 lg:grid-cols-6 [&_.control]:w-full [&_.control]:min-w-0">
        <Field name="Rentang waktu"><select className="control" {...bind('window')}>{WINDOWS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field>
        {form.window === 'custom' && <>
          <Field name="Mulai"><input type="datetime-local" required className="control" {...bind('start')} /></Field>
          <Field name="Sampai"><input type="datetime-local" required className="control" {...bind('end')} /></Field>
        </>}
        <Field name="IP mana pun"><input className="control" placeholder="10.10.0.0/16" {...bind('ip')} /></Field>
        <Field name="Source IP"><input className="control" placeholder="IP atau CIDR" {...bind('src')} /></Field>
        <Field name="Destination IP"><input className="control" placeholder="IP atau CIDR" {...bind('dst')} /></Field>
        <Field name="Port"><input className="control" inputMode="numeric" placeholder="443" {...bind('port')} /></Field>
        <Field name="Protokol"><input className="control" list="protocols" placeholder="tcp atau 6" {...bind('protocol')} /></Field>
        <datalist id="protocols">{['TCP', 'UDP', 'ICMP', 'GRE', 'ESP', 'ICMPv6'].map((p) => <option key={p} value={p} />)}</datalist>
        <Field name="Interface (ifIndex)"><input className="control" inputMode="numeric" list="ifaces" {...bind('iface')} /></Field>
        <datalist id="ifaces">{options?.interfaces.map((i) => <option key={i} value={i} />)}</datalist>
        <Field name="Platform"><select className="control" {...bind('platform')}><option value="">Semua</option>{(options?.platforms ?? (form.platform ? [form.platform] : [])).map((p) => <option key={p} value={p}>{label(p)}</option>)}</select></Field>
        <Field name="Arah"><select className="control" {...bind('direction')}><option value="">Semua</option>{['in', 'out', 'internal', 'transit'].map((d) => <option key={d} value={d}>{label(d)}</option>)}</select></Field>
        <Field name="Router"><select className="control" {...bind('exporter')}><option value="">Semua</option>{(options?.exporters ?? (form.exporter ? [form.exporter] : [])).map((e) => <option key={e}>{e}</option>)}</select></Field>
        <Field name="Batas baris"><select className="control" {...bind('limit')}>{['50', '100', '250', '500', '1000'].map((l) => <option key={l}>{l}</option>)}</select></Field>
        <div className="col-span-2 flex items-end gap-2 [&>*]:shrink-0 [&_.control]:w-auto!">
          <button className="h-8 whitespace-nowrap rounded bg-[#1b64be] px-4 font-semibold text-white hover:bg-[#1757ac]">Cari flow</button>
          <button type="button" className="control" onClick={() => set(Object.fromEntries(FIELDS.map((f) => [f, ''])))}>Hapus filter</button>
          <a className="control inline-flex items-center whitespace-nowrap" href={csv} download>Export CSV</a>
        </div>
      </form>
      {error && <ErrorNote message={error} onRetry={reload} />}
      {!data && !error && <Loading />}
      {data && !error && (
        <section className={`min-w-0 rounded-md border border-line bg-panel ${loading ? 'opacity-60' : ''}`}>
          <p className="px-3 py-2 text-muted" role="status">
            {data.totals.flows === 0
              ? 'Tidak ada flow yang cocok. Perlebar rentang waktu atau kurangi filter.'
              : `Menampilkan ${count(data.rows.length)} dari ${count(data.totals.flows)} flow yang cocok, total ${volume(data.totals.bytes)}. Export CSV memuat paling banyak 100.000 baris.`}
          </p>
          {data.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="data-table whitespace-nowrap">
                <thead><tr>
                  <SortHead id="time">Waktu</SortHead><th>Source</th><th>Destination</th><th>Protokol</th><th className="num">If masuk</th><th className="num">If keluar</th>
                  <SortHead id="bytes">Bytes</SortHead><SortHead id="packets">Paket</SortHead><th className="num">Durasi</th><th>Arah</th><th>Platform</th><th>Router</th>
                </tr></thead>
                <tbody>
                  {data.rows.map((r, i) => (
                    <tr key={i}>
                      <td>{stamp(r.t)}</td>
                      <td><Cell field="src" value={r.src_ip} /><span className="text-muted">{r.src_port ? ` : ${r.src_port}` : ''}</span></td>
                      <td><Cell field="dst" value={r.dst_ip} /><span className="text-muted">{r.dst_port ? ` : ${r.dst_port}` : ''}</span></td>
                      <td>{r.protocol}</td><td className="num">{r.input_if}</td><td className="num">{r.output_if}</td>
                      <td className="num">{volume(r.bytes)}</td><td className="num">{count(r.packets)}</td><td className="num text-muted">{duration(r.duration_ms)}</td>
                      <td>{label(r.direction)}</td><td><Cell field="platform" value={r.platform}>{label(r.platform)}</Cell>{r.platform === 'Other' && r.as_org && <span className="ml-2 text-muted">{r.as_org}</span>}</td>
                      <td className="text-muted">{r.exporter}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
