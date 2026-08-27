/** Per-interview idempotency guard for competing close/disconnect callbacks. */
export class ShutdownGate {
  private started = false;

  begin(): boolean {
    if (this.started) return false;
    this.started = true;
    return true;
  }
}
