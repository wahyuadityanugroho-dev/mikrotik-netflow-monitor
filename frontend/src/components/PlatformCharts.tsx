import { format } from 'echarts/core';
import { useMemo } from 'react';
import type { PlatformItem, PlatformShare } from '../lib/api';
import { percent, rate, volume } from '../lib/format';
import { label } from '../lib/labels';
import { useColors } from '../lib/settings';
import { EChart } from './EChart';
import { platformColor } from './TrafficChart';
import { Swatch } from './ui';

/** Donut hanya memuat platform berwarna tetap; sisanya digabung agar tetap terbaca. */
function donutSlices(items: PlatformItem[]) {
  const main = items.filter((i) => i.slot !== null);
  const rest = items.filter((i) => i.slot === null);
  const sum = (k: 'bytes' | 'mbps' | 'share') => rest.reduce((s, i) => s + i[k], 0);
  return [
    ...main.sort((a, b) => a.slot! - b.slot!),
    ...(rest.length ? [{ name: 'Other', slot: null, bytes: sum('bytes'), mbps: sum('mbps'), share: sum('share') }] : []),
  ];
}

export function PlatformDonut({ data, height = 220 }: { data: PlatformShare; height?: number }) {
  const c = useColors();
  const option = useMemo(() => ({
    animation: false,
    tooltip: {
      backgroundColor: c.raised, borderColor: c.line, textStyle: { color: c.ink, fontFamily: 'IBM Plex Sans', fontSize: 12 },
      formatter: (p: { name: string; data: { mbps: number; share: number; value: number } }) =>
        `<b>${format.encodeHTML(p.name)}</b><br>${percent(p.data.share)}<br>${rate(p.data.mbps)}<br>${volume(p.data.value)}`,
    },
    series: [{
      type: 'pie', radius: ['62%', '92%'], center: ['50%', '50%'], label: { show: false }, emphasis: { scale: false },
      itemStyle: { borderColor: c.panel, borderWidth: 2 },
      data: donutSlices(data.items).map((i) => ({ name: label(i.name), value: i.bytes, mbps: i.mbps, share: i.share, itemStyle: { color: platformColor(c, i.slot) } })),
    }],
  }), [data, c]);
  return (
    <div className="relative">
      <EChart option={option} height={height} label="Donut persentase trafik per platform. Angkanya ada di tabel." />
      <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
        <span className="text-xl font-semibold">{rate(data.totalMbps)}</span>
        <span className="text-[13px] text-muted">trafik internet</span>
      </div>
    </div>
  );
}

export function PlatformTable({ data, detailed = false }: { data: PlatformShare; detailed?: boolean }) {
  const c = useColors();
  const max = Math.max(...data.items.map((i) => i.share), 0.0001);
  return (
    <div className="overflow-x-auto pb-1">
      <table className="data-table">
        <thead>
          <tr>
            <th>Platform</th><th className="num">Porsi</th>{detailed && <th className="w-2/5 min-w-28"><span className="sr-only">Batang porsi</span></th>}
            <th className="num">Laju</th><th className="num">Volume</th>
            {detailed && <><th className="num">Masuk</th><th className="num">Keluar</th></>}
          </tr>
        </thead>
        <tbody>
          {data.items.map((i) => (
            <tr key={i.name}>
              <td className="whitespace-nowrap"><Swatch color={platformColor(c, i.slot)} />{label(i.name)}</td>
              <td className="num font-semibold">{percent(i.share)}</td>
              {detailed && (
                <td><div className="h-4 min-w-px rounded-r" style={{ width: `${(i.share / max) * 100}%`, background: platformColor(c, i.slot) }} /></td>
              )}
              <td className="num">{rate(i.mbps)}</td>
              <td className="num text-muted">{volume(i.bytes)}</td>
              {detailed && <><td className="num text-muted">{volume(i.bytesIn)}</td><td className="num text-muted">{volume(i.bytesOut)}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const PlatformCaveat = () => (
  <p className="max-w-[78ch] px-3 pt-1 pb-3 text-[13px] text-muted">
    NetFlow hanya membawa alamat IP, tanpa nama domain (SNI). Layanan yang berbagi ASN atau CDN digabung per platform:
    Facebook, Instagram, dan WhatsApp tampil sebagai Meta, dan situs di balik Cloudflare tampil sebagai Cloudflare.
  </p>
);
