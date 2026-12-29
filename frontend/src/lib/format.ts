const nf = (n: number, digits: number) => n.toLocaleString('id-ID', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Angka tiga digit bermakna: 1,23 / 12,3 / 123. */
const compact = (n: number) => nf(n, n === 0 || n >= 100 ? 0 : n >= 10 ? 1 : 2);

export function rate(mbps: number): string {
  const v = Math.abs(mbps);
  if (v >= 1000) return `${compact(v / 1000)} Gbps`;
  if (v >= 1 || v === 0) return `${compact(v)} Mbps`;
  return `${compact(v * 1000)} Kbps`;
}

export function volume(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let v = bytes, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${i === 0 ? nf(v, 0) : compact(v)} ${units[i]}`;
}

export const count = (n: number) => nf(n, 0);
export const decimal = (n: number) => compact(n);
export const percent = (x: number) => (x > 0 && x < 0.001 ? '<0,1%' : `${nf(x * 100, 1)}%`);

const time = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateTime = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const clock = (sec: number) => time.format(sec * 1000);
export const stamp = (sec: number) => dateTime.format(sec * 1000);

export function ago(sec: number): string {
  if (sec < 60) return `${sec} detik lalu`;
  if (sec < 3600) return `${Math.floor(sec / 60)} menit lalu`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} jam lalu`;
  return `${Math.floor(sec / 86400)} hari lalu`;
}

export const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${decimal(ms / 1000)} dtk`);
