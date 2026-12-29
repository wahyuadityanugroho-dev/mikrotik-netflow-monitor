const NAMES: Record<string, string> = {
  in: 'Masuk (In)', out: 'Keluar (Out)', internal: 'Lokal', transit: 'Transit', Other: 'Lainnya', Internal: 'Lokal',
};
export const label = (name: string) => NAMES[name] ?? name;

export const RANGES = [['15m', '15m'], ['1h', '1h'], ['6h', '6h'], ['24h', '24h'], ['7d', '7d']] as const;
export const RANGE_TEXT: Record<string, string> = {
  '15m': '15 menit terakhir', '1h': '1 jam terakhir', '6h': '6 jam terakhir', '24h': '24 jam terakhir', '7d': '7 hari terakhir',
};
