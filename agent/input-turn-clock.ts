/** OpenAI's final transcript lacks speech timing; preserve it across async delivery. */
export class InputTurnClock {
  private readonly starts: number[] = [];
  private readonly items = new Map<string, number>();

  start(at: number) {
    this.starts.push(at);
  }

  transcribed(id: string, at: number) {
    if (!this.items.has(id)) this.items.set(id, this.starts.shift() ?? at);
  }

  take(id: string): number | undefined {
    const at = this.items.get(id);
    this.items.delete(id);
    return at;
  }
}
