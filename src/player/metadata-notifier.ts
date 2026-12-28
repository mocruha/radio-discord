export interface MetadataNotifierOptions {
  minNoticeIntervalMs?: number;
  now?: () => number;
  onPresence: (radioName: string, title: string | null) => void;
  onNotice: (radioName: string, title: string) => void;
}

const DEFAULT_MIN_NOTICE_INTERVAL_MS = 20_000;

export class MetadataNotifier {
  private readonly minNoticeIntervalMs: number;
  private readonly now: () => number;
  private readonly onPresence: (radioName: string, title: string | null) => void;
  private readonly onNotice: (radioName: string, title: string) => void;
  private currentRadioName: string | null = null;
  private currentTitle: string | null = null;
  private lastNoticeAt: number | null = null;

  constructor(options: MetadataNotifierOptions) {
    this.minNoticeIntervalMs = options.minNoticeIntervalMs ?? DEFAULT_MIN_NOTICE_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.onPresence = options.onPresence;
    this.onNotice = options.onNotice;
  }

  get radioName(): string | null {
    return this.currentRadioName;
  }

  get title(): string | null {
    return this.currentTitle;
  }

  setRadio(radioName: string): void {
    this.currentRadioName = radioName;
    this.currentTitle = null;
    this.lastNoticeAt = null;
    this.onPresence(radioName, null);
  }

  handleTitle(rawTitle: string): void {
    if (!this.currentRadioName) return;
    const cleaned = rawTitle.trim();
    if (!cleaned || cleaned === this.currentTitle) return;

    this.currentTitle = cleaned;
    this.onPresence(this.currentRadioName, cleaned);

    const timestamp = this.now();
    if (this.lastNoticeAt === null || timestamp - this.lastNoticeAt >= this.minNoticeIntervalMs) {
      this.lastNoticeAt = timestamp;
      this.onNotice(this.currentRadioName, cleaned);
    }
  }

  clear(): void {
    this.currentRadioName = null;
    this.currentTitle = null;
    this.lastNoticeAt = null;
  }
}
