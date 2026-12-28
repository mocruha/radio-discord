import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetadataNotifier } from "../src/player/metadata-notifier.js";

describe("MetadataNotifier", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignora título vazio ou repetido", () => {
    const onPresence = vi.fn();
    const onNotice = vi.fn();
    const notifier = new MetadataNotifier({ onPresence, onNotice });

    notifier.setRadio("Antena 1");
    onPresence.mockClear();

    notifier.handleTitle("   ");
    expect(onPresence).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();

    notifier.handleTitle("Música A");
    notifier.handleTitle("Música A");
    expect(onPresence).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it("aplica antispam de 20 s no chat mas sempre atualiza a presença", () => {
    const onPresence = vi.fn();
    const onNotice = vi.fn();
    const notifier = new MetadataNotifier({
      minNoticeIntervalMs: 20_000,
      onPresence,
      onNotice,
    });

    notifier.setRadio("Kiss FM");
    notifier.handleTitle("Faixa 1");
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onPresence).toHaveBeenLastCalledWith("Kiss FM", "Faixa 1");

    vi.advanceTimersByTime(10_000);
    notifier.handleTitle("Faixa 2");
    expect(onPresence).toHaveBeenLastCalledWith("Kiss FM", "Faixa 2");
    expect(onNotice).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_000);
    notifier.handleTitle("Faixa 3");
    expect(onPresence).toHaveBeenLastCalledWith("Kiss FM", "Faixa 3");
    expect(onNotice).toHaveBeenCalledTimes(2);
    expect(onNotice).toHaveBeenLastCalledWith("Kiss FM", "Faixa 3");
  });

  it("reseta estado ao trocar de rádio", () => {
    const onNotice = vi.fn();
    const notifier = new MetadataNotifier({
      onPresence: () => {},
      onNotice,
    });

    notifier.setRadio("Rádio 1");
    notifier.handleTitle("Faixa X");
    expect(onNotice).toHaveBeenCalledTimes(1);

    notifier.setRadio("Rádio 2");
    notifier.handleTitle("Faixa X");
    expect(onNotice).toHaveBeenCalledTimes(2);
    expect(onNotice).toHaveBeenLastCalledWith("Rádio 2", "Faixa X");
  });
});
