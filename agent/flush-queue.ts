/** Serializes transcript writes so a final drain cannot race a periodic flush. */
export class FlushQueue<T> {
  private readonly pending: T[] = [];
  private active: Promise<void> | null = null;

  get length(): number {
    return this.pending.length;
  }

  push(item: T): void {
    this.pending.push(item);
  }

  async flush(send: (batch: T[]) => Promise<boolean>, force = false): Promise<void> {
    while (this.active) {
      await this.active;
      if (!force) return;
    }

    if (this.pending.length === 0) return;
    const work = this.drain(send, force);
    this.active = work;
    try {
      await work;
    } finally {
      if (this.active === work) this.active = null;
    }
  }

  private async drain(
    send: (batch: T[]) => Promise<boolean>,
    force: boolean,
  ): Promise<void> {
    do {
      const batch = this.pending.splice(0, this.pending.length);
      if (batch.length === 0) return;
      let sent = false;
      try { sent = await send(batch); } catch { /* Retain the batch for retry. */ }
      if (!sent) {
        this.pending.unshift(...batch);
        return;
      }
    } while (force && this.pending.length > 0);
  }
}
