import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePoll, type FilterOptions } from '../lib/api';
import { RANGES } from '../lib/labels';
import { Segmented } from './ui';

/** Filter disimpan di URL supaya tampilan bisa dibagikan dan tahan reload. */
export function useParams() {
  const [params, setParams] = useSearchParams();
  const set = useCallback((patch: Record<string, string>) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
      return next;
    }, { replace: true });
  }, [setParams]);
  return { get: (k: string) => params.get(k) ?? '', set, params };
}

export const useFilterOptions = () => usePoll<FilterOptions>('/api/filters', 60_000).data;

export const RangePicker = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <Segmented label="Rentang waktu" value={value} options={RANGES} onChange={onChange} />
);

export function ExporterSelect({ value, options, onChange }: { value: string; options: string[]; onChange: (v: string) => void }) {
  const all = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <select aria-label="Router" className="control" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Semua router</option>
      {all.map((e) => <option key={e}>{e}</option>)}
    </select>
  );
}

export function InterfaceSelect({ value, options, onChange }: { value: string; options: number[]; onChange: (v: string) => void }) {
  const all = value && !options.includes(Number(value)) ? [Number(value), ...options] : options;
  return (
    <select aria-label="Interface" className="control" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Semua interface</option>
      {all.map((i) => <option key={i} value={i}>ifIndex {i}</option>)}
    </select>
  );
}
