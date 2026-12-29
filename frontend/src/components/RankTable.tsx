import type { ReactNode } from 'react';
import { rate, volume } from '../lib/format';
import { Panel } from './ui';

export interface RankRow { key: string; main: ReactNode; sub?: string; bytes: number; mbps: number }

export function RankTable({ title, note, head, rows }: { title: string; note: string; head: string; rows: RankRow[] }) {
  const max = Math.max(...rows.map((r) => r.bytes), 1);
  return (
    <Panel title={title} note={note}>
      <div className="overflow-x-auto pb-1">
        <table className="data-table">
          <thead><tr><th>{head}</th><th className="w-1/4"><span className="sr-only">Perbandingan</span></th><th className="num">Laju</th><th className="num">Volume</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td className="whitespace-nowrap">{r.main}{r.sub && <span className="ml-2 text-muted">{r.sub}</span>}</td>
                <td><div className="h-2 min-w-px rounded-r-sm bg-accent" style={{ width: `${(r.bytes / max) * 100}%` }} /></td>
                <td className="num">{rate(r.mbps)}</td>
                <td className="num text-muted">{volume(r.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
