import type { ServerResponse } from 'node:http';
import { createLogger, errText } from '../shared/logger';

const log = createLogger('live');
const INTERVAL_MS = 5000;

/** Satu kueri berkala dibagi ke semua klien SSE; berhenti saat tidak ada klien. */
export class LiveFeed {
  private clients = new Set<ServerResponse>();
  private timer: NodeJS.Timeout | null = null;
  private last = '';

  constructor(private read: () => Promise<unknown>) {}

  attach(res: ServerResponse): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    if (this.last && this.timer) res.write(this.last);
    this.clients.add(res);
    res.on('close', () => {
      this.clients.delete(res);
      if (!this.clients.size) this.stop();
    });
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), INTERVAL_MS);
      void this.tick();
    }
  }

  private async tick(): Promise<void> {
    try {
      this.last = `data: ${JSON.stringify(await this.read())}\n\n`;
    } catch (e) {
      log.error('Live feed gagal membaca data', { error: errText(e) });
      this.last = 'event: fault\ndata: {}\n\n';
    }
    for (const c of this.clients) c.write(this.last);
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  close(): void {
    this.stop();
    for (const c of this.clients) c.end();
  }
}
