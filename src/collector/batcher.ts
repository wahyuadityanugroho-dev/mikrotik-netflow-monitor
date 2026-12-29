import { createLogger, errText } from '../shared/logger';

const log = createLogger('batcher');

/**
 * Menampung baris di memori dan menulisnya per batch. Hanya satu insert berjalan
 * pada satu waktu; bila DB gagal, batch yang sama dicoba lagi dengan jeda.
 */
export class Batcher<T> {
  private buffer: T[] = [];
  private flushing: Promise<void> | null = null;
  private timer: NodeJS.Timeout;
  private failures = 0;
  private retryAt = 0;
  dropped = 0;
  written = 0;

  constructor(
    private insert: (rows: T[]) => Promise<void>,
    private opts: { batchSize: number; intervalMs: number; maxRows: number },
  ) {
    this.timer = setInterval(() => void this.flush(), opts.intervalMs);
  }

  get pending(): number { return this.buffer.length; }

  push(rows: T[]): void {
    const room = this.opts.maxRows - this.buffer.length;
    const take = Math.min(room, rows.length);
    for (let i = 0; i < take; i++) this.buffer.push(rows[i]!);
    this.dropped += rows.length - take;
    if (this.buffer.length >= this.opts.batchSize) void this.flush();
  }

  flush(force = false): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.buffer.length === 0 || (!force && Date.now() < this.retryAt)) return Promise.resolve();
    this.flushing = this.drain().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  private async drain(): Promise<void> {
    do {
      const batch = this.buffer.slice(0, this.opts.batchSize);
      try {
        await this.insert(batch);
      } catch (e) {
        this.failures++;
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures, 5));
        this.retryAt = Date.now() + delay;
        log.error('Insert gagal, batch disimpan untuk dicoba lagi', { error: errText(e), pending: this.buffer.length, retryMs: delay });
        return;
      }
      this.buffer.splice(0, batch.length);
      this.written += batch.length;
      this.failures = 0;
      this.retryAt = 0;
    } while (this.buffer.length >= this.opts.batchSize);
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.flushing;
    if (this.buffer.length) await this.flush(true);
    if (this.buffer.length) log.error('Keluar dengan baris yang belum tertulis', { rows: this.buffer.length });
  }
}
