import { existsSync } from 'node:fs';
import path from 'node:path';

/** Akar proyek: dist/shared atau src/shared sama-sama dua tingkat di bawahnya. */
export const ROOT = path.resolve(__dirname, '..', '..');

const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile); // tidak menimpa env yang sudah ada

function str(name: string, fallback: string): string {
  const v = process.env[name]?.trim();
  return v ? v : fallback;
}

function int(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name}="${raw}" tidak valid: harus bilangan bulat ${min}..${max}`);
  }
  return n;
}

const list = (name: string, fallback: string): string[] =>
  str(name, fallback).split(',').map((s) => s.trim()).filter(Boolean);

const file = (name: string, fallback: string): string => path.resolve(ROOT, str(name, fallback));

const driver = str('DB_DRIVER', 'clickhouse');
if (driver !== 'clickhouse' && driver !== 'sqlite') {
  throw new Error(`DB_DRIVER="${driver}" tidak dikenal: pakai clickhouse atau sqlite`);
}

export const config = {
  logLevel: str('LOG_LEVEL', 'info'),
  db: {
    driver: driver as 'clickhouse' | 'sqlite',
    clickhouse: {
      url: str('CLICKHOUSE_URL', 'http://127.0.0.1:8123'),
      database: str('CLICKHOUSE_DATABASE', 'netflow'),
      username: str('CLICKHOUSE_USER', 'default'),
      password: str('CLICKHOUSE_PASSWORD', ''),
    },
    sqlitePath: file('SQLITE_PATH', './data/netflow.db'),
    rawRetentionDays: int('RAW_RETENTION_DAYS', 7, 1, 3650),
    rollupRetentionDays: int('ROLLUP_RETENTION_DAYS', 90, 8, 3650),
  },
  collector: {
    host: str('COLLECTOR_HOST', '0.0.0.0'),
    port: int('COLLECTOR_PORT', 2055, 1, 65535),
    allowedExporters: list('ALLOWED_EXPORTERS', ''),
    batchSize: int('BATCH_SIZE', 5000, 1, 1_000_000),
    batchIntervalMs: int('BATCH_INTERVAL_MS', 2000, 100, 60_000),
    maxBufferRows: int('MAX_BUFFER_ROWS', 200_000, 1000, 10_000_000),
    recvBufferBytes: int('UDP_RECV_BUFFER_BYTES', 8_388_608, 65_536, 1_073_741_824),
    samplingRate: int('SAMPLING_RATE', 1, 1, 1_000_000),
  },
  localNetworks: list(
    'LOCAL_NETWORKS',
    '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10,fc00::/7',
  ),
  platformsFile: file('PLATFORMS_FILE', './config/platforms.json'),
  asnDbFile: file('ASN_DB_FILE', './data/GeoLite2-ASN.mmdb'),
  appName: str('APP_NAME', 'NetFlow Monitor'),
  web: {
    /** user:salt:hash dari `npm run login`; kosong = tanpa login. */
    auth: str('WEB_AUTH', ''),
    /** IP/CIDR yang boleh terhubung; kosong = semua. Loopback selalu boleh. */
    allowedIps: list('WEB_ALLOWED_IPS', ''),
    host: str('WEB_HOST', '127.0.0.1'),
    port: int('WEB_PORT', 3055, 1, 65535),
  },
} as const;
