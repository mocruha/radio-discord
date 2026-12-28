export const RECONNECT_DELAYS_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000, 30_000];

export class ReconnectScheduler {
  private readonly delaysMs: readonly number[];
  private attemptIndex = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(delaysMs: readonly number[] = RECONNECT_DELAYS_MS) {
    this.delaysMs = delaysMs;
  }

  get attemptsMade(): number {
    return this.attemptIndex;
  }

  schedule(fn: () => void): boolean {
    if (this.timer !== null) return true;
    const delay = this.delaysMs[this.attemptIndex];
    if (delay === undefined) return false;

    this.attemptIndex += 1;
    this.timer = setTimeout(() => {
      this.timer = null;
      fn();
    }, delay);
    return true;
  }

  reset(): void {
    this.attemptIndex = 0;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  cancel(): void {
    this.reset();
  }
}
