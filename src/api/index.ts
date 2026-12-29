import { config } from '../shared/config';
import { createEnricher, loadPlatforms, type PlatformDef } from '../shared/enricher';
import { createLogger, errText } from '../shared/logger';
import { createStorage } from '../storage';
import { Queries } from './queries';
import { buildServer } from './server';

const log = createLogger('web');
const PLATFORM_REFRESH_MS = 10_000;

async function main(): Promise<void> {
  const storage = await createStorage();
  const { enricher } = createEnricher(config);

  let platforms: PlatformDef[] = loadPlatforms(config.platformsFile);
  setInterval(() => {
    try { platforms = loadPlatforms(config.platformsFile); } catch { /* enricher sudah mencatat galatnya */ }
  }, PLATFORM_REFRESH_MS).unref();

  const app = await buildServer(new Queries(storage, enricher, () => platforms), { appName: config.appName, auth: config.web.auth, allowedIps: config.web.allowedIps });
  if (!config.web.auth && !['127.0.0.1', '::1', 'localhost'].includes(config.web.host)) {
    log.warn('Dashboard terbuka ke jaringan tanpa login. Isi WEB_AUTH atau batasi WEB_ALLOWED_IPS.');
  }
  await app.listen({ host: config.web.host, port: config.web.port });
  log.info('Dashboard siap', { url: `http://${config.web.host}:${config.web.port}`, db: storage.driver });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await app.close();
    await storage.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((e: unknown) => {
  log.error('Web gagal dijalankan', { error: errText(e) });
  process.exit(1);
});
