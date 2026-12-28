export class IdleTimer {
  private readonly timeoutMs: number;
  private readonly onTimeout: () => void;
  private timer: NodeJS.Timeout | null = null;

  constructor(timeoutMs: number, onTimeout: () => void) {
    this.timeoutMs = timeoutMs;
    this.onTimeout = onTimeout;
  }

  updateHumanCount(count: number): void {
    if (count > 0) {
      this.cancel();
      return;
    }

    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onTimeout();
    }, this.timeoutMs);
  }

  isPending(): boolean {
    return this.timer !== null;
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
