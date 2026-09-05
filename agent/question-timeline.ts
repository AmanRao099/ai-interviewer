/** Resolve ownership at speech time, never at delayed transcript delivery time. */
export class QuestionTimeline {
  private readonly changes: { at: number; id: string }[] = [];

  mark(id: string, at: number) {
    if (this.changes.at(-1)?.id !== id) this.changes.push({ at, id });
  }

  questionAt(at: number): string | null {
    for (let i = this.changes.length - 1; i >= 0; i--) {
      if (this.changes[i].at <= at) return this.changes[i].id;
    }
    return null;
  }
}
