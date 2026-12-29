import { format } from 'echarts/core';
import { useMemo } from 'react';
import type { PlatformItem, SeriesSet } from '../lib/api';
import { rate, stamp } from '../lib/format';
import { label } from '../lib/labels';
import { useColors, type Colors } from '../lib/settings';
import { EChart } from './EChart';
import { Swatch } from './ui';

export type SeriesBy = 'direction' | 'protocol' | 'platform';
const DIRECTIONS = ['in', 'out', 'internal', 'transit'];
/** Warna tetap per protokol, supaya tidak berganti saat peringkatnya berubah. */
const PROTOCOLS = ['TCP', 'UDP', 'ICMP', 'GRE', 'ESP', 'ICMPv6', 'OSPF'];

export const platformColor = (c: Colors, slot: number | null) => (slot === null ? c.other : c.series[slot]!);

function colorOf(c: Colors, by: SeriesBy, name: string, platforms: PlatformItem[]): string {
  if (by === 'platform') return platformColor(c, platforms.find((p) => p.name === name)?.slot ?? null);
  const i = (by === 'direction' ? DIRECTIONS : PROTOCOLS).indexOf(name);
  return i < 0 ? c.other : c.series[i]!;
}

export function TrafficChart({ data, by, platforms = [], height = 260, fontSize = 12, table = true }: { data: SeriesSet; by: SeriesBy; platforms?: PlatformItem[]; height?: number | string; fontSize?: number; table?: boolean }) {
  const c = useColors();

  const option = useMemo(() => {
    const mirrored = by === 'direction';
    return {
      animation: false,
      grid: { left: 8, right: 14, top: 12, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        backgroundColor: c.raised, borderColor: c.line, textStyle: { color: c.ink, fontFamily: 'IBM Plex Sans', fontSize: 12 },
        axisPointer: { type: 'line', lineStyle: { color: c.muted, width: 1, type: 'solid' } },
        formatter: (items: { seriesName: string; value: [number, number]; color: string }[]) => {
          const rows = items.map((i) => `<tr><td style="padding-right:16px"><span style="display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px;background:${i.color}"></span>${format.encodeHTML(i.seriesName)}</td><td style="text-align:right">${rate(i.value[1])}</td></tr>`);
          return `<div style="margin-bottom:4px">${stamp((items[0]?.value[0] ?? 0) / 1000)}</div><table>${rows.join('')}</table>`;
        },
      },
      xAxis: { type: 'time', axisLine: { lineStyle: { color: c.line } }, axisTick: { show: false }, axisLabel: { color: c.muted, hideOverlap: true, fontSize, fontFamily: 'IBM Plex Sans', formatter: { day: '{d}/{M}', hour: '{HH}:{mm}', minute: '{HH}:{mm}', second: '{HH}:{mm}:{ss}' } }, splitLine: { show: false } },
      yAxis: { type: 'value', axisLabel: { color: c.muted, fontSize, fontFamily: 'IBM Plex Sans', formatter: (v: number) => rate(v) }, splitLine: { lineStyle: { color: c.line, width: 1 } } },
      series: data.series.map((s) => {
        const color = colorOf(c, by, s.name, platforms);
        // Mode arah: In ke atas dan Out ke bawah garis nol; lokal/transit berupa garis.
        const area = !mirrored || s.name === 'in' || s.name === 'out';
        const sign = mirrored && s.name === 'out' ? -1 : 1;
        return {
          name: label(s.name), type: 'line', color, symbol: 'none', sampling: 'lttb',
          stack: mirrored ? undefined : 'total',
          lineStyle: { width: mirrored ? 2 : 1, color },
          areaStyle: area ? { color, opacity: mirrored ? 0.22 : 0.6 } : undefined,
          emphasis: { disabled: true },
          data: data.times.map((t, i) => [t * 1000, sign * (s.values[i] ?? 0)]),
        };
      }),
    };
  }, [data, by, platforms, c, fontSize]);

  const chart = <EChart option={option} height={height} label={`Grafik trafik, ${data.series.length} seri`} />;
  if (!table) return chart;
  return (
    <>
      {chart}
      <div className="overflow-x-auto pb-1">
        <table className="data-table">
          <thead><tr><th>{by === 'direction' ? 'Arah' : by === 'protocol' ? 'Protokol' : 'Platform'}</th><th className="num">Terakhir</th><th className="num">Rata-rata</th><th className="num">Puncak</th></tr></thead>
          <tbody>
            {data.series.map((s) => (
              <tr key={s.name}>
                <td><Swatch color={colorOf(c, by, s.name, platforms)} />{label(s.name)}</td>
                <td className="num">{rate(s.values.at(-1) ?? 0)}</td>
                <td className="num">{rate(s.values.reduce((a, b) => a + b, 0) / Math.max(1, s.values.length))}</td>
                <td className="num">{rate(Math.max(0, ...s.values))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
