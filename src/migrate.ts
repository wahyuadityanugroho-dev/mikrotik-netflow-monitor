import { config } from './shared/config';
import { createLogger, errText } from './shared/logger';
import { createStorage } from './storage';

const log = createLogger('migrate');

createStorage()
  .then(async (s) => {
    await s.migrate();
    await s.close();
    log.info('Skema siap', { db: config.db.driver });
  })
  .catch((e: unknown) => {
    log.error('Migrasi gagal', { error: errText(e) });
    process.exit(1);
  });
